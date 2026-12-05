import { defineTool, redactSecrets, type CapabilityKind, type DolfinhosTool, type RiskLevel, type ServerContext } from '@dolfinhos/core';
import { untrusted, zodFromJsonSchema } from './schema.js';

const PROTOCOL_VERSION = '2025-06-18';

export interface McpRemoteTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, any>;
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
}

export interface McpClientOptions {
  /** Endereço do servidor MCP (Streamable HTTP). */
  url: string;
  headers?: Record<string, string>;
  /** Padrão: 30 s por chamada. */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export interface McpClient {
  listTools(): Promise<McpRemoteTool[]>;
  callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ content: unknown[]; structuredContent?: unknown; isError?: boolean }>;
}

export class McpClientError extends Error {
  constructor(message: string) {
    super(redactSecrets(message));
    this.name = 'McpClientError';
  }
}

/** A resposta pode vir em JSON ou em SSE; aqui pega a mensagem com o id pedido. */
async function readMessage(res: Response, id: number) {
  const type = res.headers.get('content-type') ?? '';
  const text = await res.text();
  const messages: any[] = [];
  if (type.includes('text/event-stream')) {
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trimStart())
        .join('\n');
      if (data) messages.push(JSON.parse(data));
    }
  } else if (text.trim()) {
    const parsed = JSON.parse(text);
    messages.push(...(Array.isArray(parsed) ? parsed : [parsed]));
  }
  const message = messages.find((m) => m && m.id === id);
  if (!message) throw new McpClientError('O servidor MCP não respondeu ao pedido.');
  if (message.error) throw new McpClientError(`Servidor MCP: ${message.error.message ?? 'erro'}`);
  return message.result;
}

/** Cliente MCP mínimo (Streamable HTTP): inicia a sessão, lista e chama ferramentas. */
export function createMcpClient(options: McpClientOptions): McpClient {
  const doFetch = options.fetch ?? fetch;
  let nextId = 1;
  let session: Promise<{ sessionId: string | null; version: string }> | null = null;

  const post = async (body: object, state: { sessionId: string | null; version: string } | null, signal?: AbortSignal) => {
    const timeout = AbortSignal.timeout(options.timeoutMs ?? 30_000);
    const res = await doFetch(options.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(state ? { 'mcp-protocol-version': state.version } : {}),
        ...(state?.sessionId ? { 'mcp-session-id': state.sessionId } : {}),
        ...options.headers,
      },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: 'error',
    });
    if (!res.ok && res.status !== 202) throw new McpClientError(`O servidor MCP respondeu ${res.status}.`);
    return res;
  };

  const init = () =>
    (session ??= (async () => {
      const id = nextId++;
      const res = await post(
        { jsonrpc: '2.0', id, method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'dolfinhos', version: '1.0.0' } } },
        null,
      );
      const result = await readMessage(res, id);
      const state = { sessionId: res.headers.get('mcp-session-id'), version: result?.protocolVersion ?? PROTOCOL_VERSION };
      await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, state);
      return state;
    })().catch((e) => {
      session = null; // tenta de novo na próxima chamada
      throw e;
    }));

  const call = async (method: string, params: object, signal?: AbortSignal) => {
    const state = await init();
    const id = nextId++;
    try {
      return await readMessage(await post({ jsonrpc: '2.0', id, method, params }, state, signal), id);
    } catch (e) {
      // Sessão expirada no servidor: começa outra uma vez.
      if (e instanceof McpClientError && /404/.test(e.message) && state.sessionId) {
        session = null;
        const fresh = await init();
        const retry = nextId++;
        return readMessage(await post({ jsonrpc: '2.0', id: retry, method, params }, fresh, signal), retry);
      }
      throw e;
    }
  };

  return {
    async listTools() {
      const tools: McpRemoteTool[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 20; page++) {
        const result = await call('tools/list', cursor ? { cursor } : {});
        tools.push(...(result?.tools ?? []));
        cursor = result?.nextCursor;
        if (!cursor) break;
      }
      return tools;
    },
    callTool: (name, args, signal) => call('tools/call', { name, arguments: args }, signal),
  };
}

export interface McpToolsOptions<TCtx extends object> extends McpClientOptions {
  /** Prefixo do nome das ferramentas, para não colidir com as da aplicação (ex.: `financeiro_`). */
  prefix?: string;
  /** Nome legível do servidor, para os avisos de conteúdo externo. */
  label?: string;
  /** Só estas ferramentas do servidor. */
  include?: (tool: McpRemoteTool) => boolean;
  /** Etiquetas das capacidades (para políticas e operadores). */
  tags?: string[];
  /** Ajuste de tipo e risco quando as anotações do servidor não dizem tudo. */
  classify?: (tool: McpRemoteTool) => { kind?: CapabilityKind; risk?: RiskLevel } | undefined;
  /** Cabeçalhos por empresa (ex.: a chave de cada uma). Com isso cada chamada abre uma sessão própria. */
  headersFor?: (ctx: TCtx) => Record<string, string> | Promise<Record<string, string>>;
}

/** Tipo da ação a partir das anotações MCP: só leitura consulta, destrutiva exclui, o resto age. */
const kindOf = (tool: McpRemoteTool): CapabilityKind =>
  tool.annotations?.readOnlyHint ? 'read' : tool.annotations?.destructiveHint ? 'delete' : 'action';

/**
 * Usa as ferramentas de um servidor MCP externo como capacidades do
 * Dolfinhos, passando pelas mesmas regras, aprovações e auditoria. É o
 * caminho para ferramentas comerciais e financeiras que já publicam MCP.
 */
export async function mcpTools<TCtx extends object = ServerContext>(options: McpToolsOptions<TCtx>): Promise<DolfinhosTool<TCtx>[]> {
  const shared = createMcpClient(options);
  const remote = (await shared.listTools()).filter((t) => !options.include || options.include(t));
  const label = options.label ?? 'um servidor MCP externo';
  return remote.map((tool) => {
    const verdict = options.classify?.(tool) ?? {};
    const name = `${options.prefix ?? ''}${tool.name}`.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 64);
    return defineTool({
      name,
      title: (tool.title ?? tool.annotations?.title ?? tool.name).slice(0, 80),
      description: (tool.description ?? tool.name).slice(0, 1000),
      kind: verdict.kind ?? kindOf(tool),
      ...(verdict.risk ? { risk: verdict.risk } : {}),
      ...(options.tags ? { tags: options.tags } : {}),
      parameters: zodFromJsonSchema(tool.inputSchema ?? { type: 'object' }),
      async execute(input: Record<string, unknown>, ctx: TCtx, meta) {
        const client = options.headersFor ? createMcpClient({ ...options, headers: { ...options.headers, ...(await options.headersFor(ctx)) } }) : shared;
        const result = await client.callTool(tool.name, input ?? {}, meta.abortSignal);
        const texts = (result.content ?? []).map((c: any) => (c?.type === 'text' ? c.text : c));
        if (result.isError) throw new McpClientError(`${label}: ${texts.map((t) => (typeof t === 'string' ? t : JSON.stringify(t))).join(' ').slice(0, 500)}`);
        return untrusted(label, result.structuredContent ?? (texts.length === 1 ? texts[0] : texts));
      },
    });
  });
}
