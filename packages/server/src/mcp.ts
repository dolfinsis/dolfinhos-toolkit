import {
  capabilityDescription,
  capabilityInfo,
  decideWithTenant,
  DEFAULT_POLICIES,
  redactSecrets,
  searchCatalog,
  selectCapabilities,
  toolJsonSchema,
  toolRules,
  type Actor,
  type AuditStore,
  type CapabilitySelector,
  type CatalogEntry,
  type DolfinhosTool,
  type KnowledgeAudience,
  type KnowledgeStore,
  type PolicyDecision,
  type PolicyRule,
  type ServerContext,
  type SettingsStore,
  type TenantSettings,
} from '@dolfinhos/core';

/** Versões da especificação MCP aceitas no transporte Streamable HTTP. */
export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';
const KNOWLEDGE_URI_PREFIX = 'dolfinhos://knowledge/';
const NO_TENANT_KEY = '_';

export interface McpPromptArg {
  description?: string;
  required?: boolean;
}

export interface McpPromptMessage {
  role: 'user' | 'assistant';
  text: string;
}

/** Prompt pronto de análise/fluxo exposto ao cliente MCP (`prompts/list` e `prompts/get`). */
export interface McpPromptDefinition<TCtx extends object = ServerContext> {
  name: string;
  title?: string;
  description?: string;
  args?: Record<string, McpPromptArg>;
  render: (args: Record<string, string>, ctx: TCtx) => string | McpPromptMessage[] | Promise<string | McpPromptMessage[]>;
}

/** Metadados OAuth 2.1 (RFC 9728) para conectores remotos (Claude.ai, ChatGPT, etc.). */
export interface McpOAuthConfig {
  /** URL pública do endpoint MCP (ex.: `https://api.minhaobra.com/dolfinhos/mcp`). */
  resource: string;
  /** Servidores de autorização OAuth 2.1 (ex.: `['https://auth.minhaobra.com']`). */
  authorizationServers: string[];
  scopesSupported?: string[];
  /** URL do documento `/.well-known/oauth-protected-resource` enviado no header `WWW-Authenticate`. */
  resourceMetadataUrl?: string;
}

export interface McpResourcesOptions<TCtx extends object = ServerContext> {
  /** Público visível via MCP (`internal`: todos os documentos da empresa; `all`: só os públicos). Padrão: `internal`. */
  audience?: KnowledgeAudience | ((ctx: TCtx) => KnowledgeAudience | Promise<KnowledgeAudience>);
}

export interface McpServerConfig<TCtx extends object = ServerContext> {
  /** Nome do servidor mostrado no Claude, Gemini, Cursor ou outro cliente MCP. */
  name: string;
  /** Versão do servidor MCP. Padrão: `1.0.0`. */
  version?: string;
  /**
   * Capacidades expostas pelo MCP (descobertas da aplicação ou criadas com `defineTool`).
   * Aceita função para catálogos montados após o bootstrap.
   */
  capabilities: DolfinhosTool<TCtx>[] | (() => DolfinhosTool<TCtx>[]);
  /** Filtra quais capacidades entram no MCP (ex.: `{ tags: ['obras'] }` ou `{ exclude: ['admin_*'] }`). */
  selector?: CapabilitySelector | CapabilitySelector[];
  /**
   * Atalho para modo somente leitura (ex.: conectar Claude/Gemini apenas para análise de dados).
   * Quando `true`, apenas capacidades `kind: 'read'` ficam visíveis e executáveis no MCP.
   */
  readOnly?: boolean;
  /**
   * Como expor as tools:
   * - `direct` (padrão): cada capacidade vira uma tool MCP diretamente.
   * - `catalog`: expõe `buscar_capacidades` e `executar_capacidade` (ideal para APIs com dezenas de rotas).
   */
  mode?: 'direct' | 'catalog';
  /**
   * Preferências e regras de negócio enviadas no handshake `initialize` do MCP.
   * Somam-se às `settings.instructions` da empresa no Studio (salvo `includeTenantInstructions: false`).
   */
  instructions?: string | ((ctx: TCtx) => string | undefined | Promise<string | undefined>);
  /** Incluir `settings.instructions` da empresa nas instruções do MCP. Padrão: `true`. */
  includeTenantInstructions?: boolean;
  /** Regras de política da aplicação (ficam acima dos padrões e abaixo de regras `final`). */
  policies?: PolicyRule<TCtx>[];
  /** Regras e preferências por empresa (as mesmas do Studio). */
  settings?: SettingsStore;
  /** Registro de auditoria das chamadas MCP. */
  audit?: AuditStore;
  /**
   * Auditar consultas (`kind: 'read'`) no MCP. Padrão: `true`, para rastrear
   * quais dados clientes externos (Claude, Gemini…) consultaram.
   */
  auditReads?: boolean;
  /**
   * O que fazer quando a política devolve `ask` (exige aprovação humana):
   * - `deny` (padrão seguro / fail-closed): recusa e explica que a ação exige aprovação.
   */
  onAsk?: 'deny';
  /**
   * Mostrar em `tools/list` ferramentas que hoje exigem aprovação (`ask`) mesmo com `onAsk: 'deny'`.
   * Padrão: `false` (anuncia apenas o que o contexto pode executar de fato).
   */
  includeAskTools?: boolean;
  /** Base de conhecimento exposta como MCP Resources (`dolfinhos://knowledge/<id>`). */
  knowledge?: KnowledgeStore;
  /** Expor documentos da base de conhecimento como MCP Resources. Padrão: `true` quando `knowledge` for informado. */
  resources?: boolean | McpResourcesOptions<TCtx>;
  /** Prompts prontos de análise/workflow expostos via `prompts/list` e `prompts/get`. */
  prompts?: McpPromptDefinition<TCtx>[];
  /** Identifica o tenant do contexto (mesma convenção do `createDolfinhos`). */
  owner?: (ctx: TCtx) => { tenantId: string | null; userId: string | null };
  /**
   * Origens permitidas no cabeçalho `Origin` (proteção contra DNS rebinding da spec MCP).
   * Se informado, requisições com `Origin` fora da lista recebem 403.
   */
  allowedOrigins?: string[] | ((origin: string) => boolean);
  /** Metadados OAuth 2.1 (RFC 9728) para conectores remotos. */
  oauth?: McpOAuthConfig;
  /** Limite máximo de caracteres serializados na resposta de uma tool. Padrão: `32000`. */
  maxOutputChars?: number;
  /** Callback para erros inesperados (log). */
  onError?: (error: unknown) => void;
}

export interface McpToolAnnotations {
  title?: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface McpToolDescriptor {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations;
}

export interface McpToolCallResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export interface McpHandleArgs<TCtx extends object> {
  body: unknown;
  ctx: TCtx;
  protocolVersion?: string | null;
  origin?: string | null;
  signal?: AbortSignal;
}

export type McpHandleResult =
  | { status: 200; body: unknown; headers: Record<string, string> }
  | { status: 202; body: null; headers: Record<string, string> }
  | { status: 400 | 403; body: unknown; headers: Record<string, string> };

export interface McpServer<TCtx extends object = ServerContext> {
  readonly name: string;
  readonly version: string;
  readonly oauth?: McpOAuthConfig;
  /** Processa uma mensagem JSON-RPC 2.0 do protocolo MCP (Streamable HTTP stateless). */
  handle(args: McpHandleArgs<TCtx>): Promise<McpHandleResult>;
  /** Lista as tools MCP visíveis para este contexto (já filtradas por política). */
  listTools(ctx: TCtx): Promise<McpToolDescriptor[]>;
  /** Executa uma tool pelo MCP com validação Zod, política, truncamento e auditoria. */
  callTool(args: { name: string; arguments?: unknown; ctx: TCtx; signal?: AbortSignal }): Promise<McpToolCallResult>;
  /** Documento de descoberta OAuth RFC 9728 (`/.well-known/oauth-protected-resource`), se configurado. */
  oauthMetadata(): Record<string, unknown> | null;
}

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcSuccess {
  jsonrpc: '2.0';
  id: string | number | null;
  result: unknown;
}

interface JsonRpcErrorResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  error: { code: number; message: string; data?: unknown };
}

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = 'RpcError';
  }
}

function defaultTenantOf(ctx: object): string | null {
  const c = ctx as { tenantId?: unknown; actor?: Actor };
  const id = c.tenantId ?? c.actor?.tenantId;
  return id == null ? null : String(id);
}

/**
 * As ferramentas de memória e do quadro leem a empresa em `ctx.tenantId` ou
 * `ctx.actor.tenantId`. Com um `owner` que a tira de outro campo, sem isto
 * elas gravariam os dados de todas as empresas juntos, em "sem empresa".
 */
export function withTenant<TCtx extends object>(ctx: TCtx, tenantId: string | null): TCtx {
  return tenantId !== null && defaultTenantOf(ctx) === null ? { ...ctx, tenantId } : ctx;
}

function withMcpChannel<TCtx extends object>(ctx: TCtx): TCtx {
  return { ...ctx, channel: 'mcp' } as TCtx;
}

function negotiateVersion(requested: string | null | undefined): string {
  if (requested && (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)) return requested;
  return DEFAULT_PROTOCOL_VERSION;
}

function isOriginAllowed(origin: string | null | undefined, rule: McpServerConfig<any>['allowedOrigins']): boolean {
  if (!rule || !origin) return true;
  if (typeof rule === 'function') return rule(origin);
  return rule.includes(origin);
}

function formatOutput(value: unknown, maxChars: number): string {
  let text: string;
  if (typeof value === 'string') {
    text = value;
  } else if (value === undefined) {
    text = 'null';
  } else {
    try {
      text = JSON.stringify(value, null, 2);
    } catch {
      text = String(value);
    }
  }
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n… (resultado truncado em ${maxChars} caracteres)`;
}

function toDescriptor<TCtx extends object>(tool: DolfinhosTool<TCtx>): McpToolDescriptor {
  const info = capabilityInfo(tool);
  return {
    name: tool.name,
    ...(tool.title ? { title: tool.title } : {}),
    description: capabilityDescription(tool),
    inputSchema: toolJsonSchema(tool.parameters),
    annotations: {
      ...(tool.title ? { title: tool.title } : {}),
      readOnlyHint: info.kind === 'read',
      destructiveHint: info.kind === 'delete' || info.risk === 'high',
      idempotentHint: info.kind === 'read' || info.kind === 'delete',
      openWorldHint: info.kind === 'send',
    },
  };
}

const CATALOG_SEARCH_TOOL = 'buscar_capacidades';
const CATALOG_EXEC_TOOL = 'executar_capacidade';

/**
 * Cria um servidor MCP (Streamable HTTP stateless) governado pelas mesmas
 * capacidades, políticas, preferências, base de conhecimento e auditoria do Dolfinhos.
 *
 * Funciona integrado ao `createDolfinhos` ou sozinho (sem precisar de chave de
 * LLM no servidor — quem roda o modelo é o cliente MCP conectado: Claude, Gemini, Cursor…).
 */
export function createMcpServer<TCtx extends object = ServerContext>(config: McpServerConfig<TCtx>): McpServer<TCtx> {
  const version = config.version ?? '1.0.0';
  const mode = config.mode ?? 'direct';
  const auditReads = config.auditReads ?? true;
  const maxOutputChars = config.maxOutputChars ?? 32_000;
  const includeTenantInstructions = config.includeTenantInstructions ?? true;
  const includeAskTools = config.includeAskTools ?? false;
  const promptsByName = new Map((config.prompts ?? []).map((p) => [p.name, p]));
  const resourcesEnabled = Boolean(config.knowledge && config.resources !== false);

  function report(error: unknown) {
    try {
      config.onError?.(error);
    } catch {
      // logger quebrado não pode derrubar a resposta MCP
    }
  }

  function tenantOf(ctx: TCtx): string | null {
    const id = config.owner ? config.owner(ctx).tenantId : defaultTenantOf(ctx);
    if (id === '' || id === NO_TENANT_KEY) throw new Error(`Dolfinhos MCP: id de empresa inválido: "${id}".`);
    return id;
  }

  /** Falha fechado: se o armazenamento de regras cair, o MCP não segue sem as restrições da empresa. */
  async function loadSettings(tenantId: string | null): Promise<TenantSettings | null> {
    if (!config.settings) return null;
    return config.settings.get(tenantId ?? NO_TENANT_KEY);
  }

  function eligibleTools(): DolfinhosTool<TCtx>[] {
    const raw = typeof config.capabilities === 'function' ? config.capabilities() : config.capabilities;
    const dedup = new Map<string, DolfinhosTool<TCtx>>();
    for (const tool of raw) {
      if (tool.internal) continue;
      if (config.readOnly && capabilityInfo(tool).kind !== 'read') continue;
      dedup.set(tool.name, tool);
    }
    const list = [...dedup.values()];
    return config.selector ? selectCapabilities(list, config.selector) : list;
  }

  async function policyFor(
    tool: DolfinhosTool<TCtx>,
    mcpCtx: TCtx,
    tenantRules: TenantSettings['rules'] | undefined,
    call?: { value: unknown },
  ): Promise<PolicyDecision> {
    const layers: ReadonlyArray<ReadonlyArray<PolicyRule<TCtx>>> = [
      DEFAULT_POLICIES as PolicyRule<TCtx>[],
      toolRules(tool) as PolicyRule<TCtx>[],
      config.policies ?? [],
    ];
    return decideWithTenant(layers, tenantRules, capabilityInfo(tool), mcpCtx, call);
  }

  async function visibleTools(mcpCtx: TCtx, tenantRules: TenantSettings['rules'] | undefined): Promise<DolfinhosTool<TCtx>[]> {
    const out: DolfinhosTool<TCtx>[] = [];
    for (const tool of eligibleTools()) {
      const decision = await policyFor(tool, mcpCtx, tenantRules);
      if (decision.mode === 'deny') continue;
      if (decision.mode === 'ask' && !includeAskTools) continue;
      out.push(tool);
    }
    return out;
  }

  async function recordAudit(args: {
    tenantId: string | null;
    mcpCtx: TCtx;
    tool: DolfinhosTool<TCtx>;
    toolCallId: string;
    input: unknown;
    decision: 'auto' | 'denied' | 'failed';
    status: 'success' | 'error' | 'denied';
    rule?: string;
    error?: string;
  }) {
    if (!config.audit) return;
    const info = capabilityInfo(args.tool);
    if (info.kind === 'read' && !auditReads && args.decision === 'auto') return;
    const actor = (args.mcpCtx as { actor?: Actor }).actor ?? null;
    await config.audit
      .append({
        id: crypto.randomUUID(),
        at: new Date().toISOString(),
        tenantId: args.tenantId,
        actor,
        channel: 'mcp',
        sessionId: 'mcp',
        runId: crypto.randomUUID(),
        agentId: 'mcp',
        toolCallId: args.toolCallId,
        capability: info.name,
        kind: info.kind,
        risk: info.risk,
        input: args.input,
        decision: args.decision,
        ...(args.rule ? { rule: args.rule } : {}),
        status: args.status,
        ...(args.error ? { error: args.error } : {}),
      })
      .catch(report);
  }

  async function resolveResourceAudience(mcpCtx: TCtx): Promise<KnowledgeAudience> {
    if (!config.resources || config.resources === true || !config.resources.audience) return 'internal';
    return typeof config.resources.audience === 'function' ? config.resources.audience(mcpCtx) : config.resources.audience;
  }

  async function resolveInstructions(mcpCtx: TCtx, settings: TenantSettings | null): Promise<string | undefined> {
    const parts: string[] = [];
    if (config.instructions) {
      const own = typeof config.instructions === 'function' ? await config.instructions(mcpCtx) : config.instructions;
      if (own?.trim()) parts.push(own.trim());
    }
    if (includeTenantInstructions && settings?.instructions?.trim()) {
      parts.push(`Preferências da empresa:\n${settings.instructions.trim()}`);
    }
    return parts.length ? parts.join('\n\n') : undefined;
  }

  function catalogMetaTools(): McpToolDescriptor[] {
    const readOnly = config.readOnly === true;
    return [
      {
        name: CATALOG_SEARCH_TOOL,
        title: 'Buscar capacidades',
        description:
          'Procura entre as ações disponíveis neste sistema por palavras-chave e devolve o nome, descrição e schema de parâmetros de cada uma.',
        inputSchema: {
          type: 'object',
          properties: {
            consulta: { type: 'string', description: 'Palavras-chave do que você quer consultar ou fazer.' },
            limite: { type: 'integer', minimum: 1, maximum: 20, description: 'Quantidade máxima de resultados (padrão: 8).' },
          },
          required: ['consulta'],
        },
        annotations: {
          title: 'Buscar capacidades',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      {
        name: CATALOG_EXEC_TOOL,
        title: 'Executar capacidade',
        description: 'Executa uma capacidade retornada por buscar_capacidades passando seus argumentos.',
        inputSchema: {
          type: 'object',
          properties: {
            capacidade: { type: 'string', description: 'Nome exato da capacidade.' },
            argumentos: { type: 'object', description: 'Argumentos conforme o inputSchema da capacidade.' },
          },
          required: ['capacidade'],
        },
        annotations: {
          title: 'Executar capacidade',
          readOnlyHint: readOnly,
          destructiveHint: !readOnly,
          idempotentHint: readOnly,
          openWorldHint: !readOnly,
        },
      },
    ];
  }

  async function invokeDirectTool(
    name: string,
    rawArgs: unknown,
    mcpCtx: TCtx,
    tenantId: string | null,
    tenantRules: TenantSettings['rules'] | undefined,
    signal?: AbortSignal,
  ): Promise<McpToolCallResult> {
    const tool = eligibleTools().find((t) => t.name === name);
    if (!tool) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Capacidade "${name}" não existe ou não está disponível no MCP.` }],
      };
    }

    const toolCallId = crypto.randomUUID();
    const argsObject = rawArgs === undefined ? {} : rawArgs;
    const parsed = await tool.parameters.safeParseAsync(argsObject);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(raiz)'}: ${i.message}`).join('; ');
      return {
        isError: true,
        content: [{ type: 'text', text: `Parâmetros inválidos. ${issues}` }],
      };
    }

    const decision = await policyFor(tool, mcpCtx, tenantRules, { value: parsed.data });
    if (decision.mode === 'deny') {
      const reason = decision.reason ?? 'Esta ação não é permitida via MCP.';
      await recordAudit({ tenantId, mcpCtx, tool, toolCallId, input: parsed.data, decision: 'denied', status: 'denied', ...(decision.rule ? { rule: decision.rule } : {}), error: reason });
      return { isError: true, content: [{ type: 'text', text: reason }] };
    }

    if (decision.mode === 'ask') {
      const reason = 'Esta ação exige aprovação humana e não está liberada para execução automática via MCP.';
      await recordAudit({ tenantId, mcpCtx, tool, toolCallId, input: parsed.data, decision: 'denied', status: 'denied', ...(decision.rule ? { rule: decision.rule } : {}), error: reason });
      return { isError: true, content: [{ type: 'text', text: reason }] };
    }

    let catalogCache: Promise<CatalogEntry[]> | undefined;
    const catalog = () => {
      catalogCache ??= visibleTools(mcpCtx, tenantRules).then((list) =>
        list.map((t) => ({ ...capabilityInfo(t), ...(t.title ? { title: t.title } : {}), description: t.description })),
      );
      return catalogCache;
    };

    try {
      const output = await tool.execute(parsed.data, mcpCtx, {
        agentId: 'mcp',
        toolCallId,
        screen: {},
        ...(signal ? { abortSignal: signal } : {}),
        catalog,
      });
      await recordAudit({ tenantId, mcpCtx, tool, toolCallId, input: parsed.data, decision: 'auto', status: 'success', ...(decision.rule ? { rule: decision.rule } : {}) });
      return { content: [{ type: 'text', text: formatOutput(output, maxOutputChars) }] };
    } catch (error) {
      const message = redactSecrets(error instanceof Error ? error.message : String(error));
      await recordAudit({ tenantId, mcpCtx, tool, toolCallId, input: parsed.data, decision: 'auto', status: 'error', ...(decision.rule ? { rule: decision.rule } : {}), error: message });
      return { isError: true, content: [{ type: 'text', text: `Erro ao executar "${name}": ${message}` }] };
    }
  }

  async function listToolsFor(ctx: TCtx): Promise<McpToolDescriptor[]> {
    const mcpCtx = withMcpChannel(ctx);
    const tenantId = tenantOf(mcpCtx);
    const settings = await loadSettings(tenantId);
    if (mode === 'catalog') return catalogMetaTools();
    const list = await visibleTools(mcpCtx, settings?.rules);
    return list.map(toDescriptor);
  }

  async function callToolFor(args: { name: string; arguments?: unknown; ctx: TCtx; signal?: AbortSignal }): Promise<McpToolCallResult> {
    let mcpCtx = withMcpChannel(args.ctx);
    const tenantId = tenantOf(mcpCtx);
    mcpCtx = withTenant(mcpCtx, tenantId);
    const settings = await loadSettings(tenantId);

    if (mode === 'catalog') {
      if (args.name === CATALOG_SEARCH_TOOL) {
        const params = (args.arguments ?? {}) as { consulta?: unknown; limite?: unknown };
        const query = typeof params.consulta === 'string' ? params.consulta.trim() : '';
        if (!query) {
          return { isError: true, content: [{ type: 'text', text: 'Informe "consulta" com palavras-chave para buscar capacidades.' }] };
        }
        const limit = typeof params.limite === 'number' && Number.isInteger(params.limite) ? Math.min(Math.max(params.limite, 1), 20) : 8;
        const allowed = await visibleTools(mcpCtx, settings?.rules);
        const byName = new Map(allowed.map((t) => [t.name, t]));
        const entries: CatalogEntry[] = allowed.map((t) => ({ ...capabilityInfo(t), ...(t.title ? { title: t.title } : {}), description: t.description }));
        const found = searchCatalog(entries, query, limit).map((entry) => {
          const tool = byName.get(entry.name)!;
          return {
            name: entry.name,
            ...(entry.title ? { title: entry.title } : {}),
            description: entry.description,
            kind: entry.kind,
            risk: entry.risk,
            inputSchema: toolJsonSchema(tool.parameters),
          };
        });
        return { content: [{ type: 'text', text: formatOutput(found, maxOutputChars) }] };
      }

      if (args.name === CATALOG_EXEC_TOOL) {
        const params = (args.arguments ?? {}) as { capacidade?: unknown; argumentos?: unknown };
        const target = typeof params.capacidade === 'string' ? params.capacidade.trim() : '';
        if (!target) {
          return { isError: true, content: [{ type: 'text', text: 'Informe "capacidade" com o nome da ação.' }] };
        }
        return invokeDirectTool(target, params.argumentos, mcpCtx, tenantId, settings?.rules, args.signal);
      }

      return {
        isError: true,
        content: [{ type: 'text', text: `No modo catalog, use "${CATALOG_SEARCH_TOOL}" ou "${CATALOG_EXEC_TOOL}".` }],
      };
    }

    return invokeDirectTool(args.name, args.arguments, mcpCtx, tenantId, settings?.rules, args.signal);
  }

  async function dispatchMethod(
    req: JsonRpcRequest,
    mcpCtx: TCtx,
    signal?: AbortSignal,
  ): Promise<{ result: unknown; protocolVersion?: string }> {
    const params = (req.params ?? {}) as Record<string, unknown>;

    switch (req.method) {
      case 'initialize': {
        const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : undefined;
        const protocolVersion = negotiateVersion(requested);
        const tenantId = tenantOf(mcpCtx);
        const settings = await loadSettings(tenantId);
        const instructions = await resolveInstructions(mcpCtx, settings);
        return {
          protocolVersion,
          result: {
            protocolVersion,
            capabilities: {
              tools: {},
              ...(resourcesEnabled ? { resources: {} } : {}),
              ...(promptsByName.size ? { prompts: {} } : {}),
            },
            serverInfo: { name: config.name, version },
            ...(instructions ? { instructions } : {}),
          },
        };
      }

      case 'ping':
        return { result: {} };

      case 'tools/list': {
        const tools = await listToolsFor(mcpCtx);
        return { result: { tools } };
      }

      case 'tools/call': {
        if (typeof params.name !== 'string' || !params.name.trim()) {
          throw new RpcError(-32602, 'Informe params.name com o nome da ferramenta.');
        }
        const callResult = await callToolFor({
          name: params.name,
          arguments: params.arguments,
          ctx: mcpCtx,
          ...(signal ? { signal } : {}),
        });
        return { result: callResult };
      }

      case 'resources/list': {
        if (!resourcesEnabled || !config.knowledge) return { result: { resources: [] } };
        const tenantId = tenantOf(mcpCtx);
        const audience = await resolveResourceAudience(mcpCtx);
        const docs = await config.knowledge.list(tenantId);
        const visible = audience === 'all' ? docs.filter((d) => d.audience === 'all') : docs;
        return {
          result: {
            resources: visible.map((d) => ({
              uri: `${KNOWLEDGE_URI_PREFIX}${encodeURIComponent(d.id)}`,
              name: d.title,
              description: d.tags.length ? `Tags: ${d.tags.join(', ')}` : `Documento da base de conhecimento (${d.audience}).`,
              mimeType: 'text/markdown',
            })),
          },
        };
      }

      case 'resources/read': {
        if (!resourcesEnabled || !config.knowledge) {
          throw new RpcError(-32002, 'Base de conhecimento não configurada neste servidor MCP.');
        }
        const uri = typeof params.uri === 'string' ? params.uri : '';
        if (!uri.startsWith(KNOWLEDGE_URI_PREFIX)) {
          throw new RpcError(-32002, `Recurso não encontrado: "${uri}".`);
        }
        let docId: string;
        try {
          docId = decodeURIComponent(uri.slice(KNOWLEDGE_URI_PREFIX.length));
        } catch {
          throw new RpcError(-32602, `URI inválida: "${uri}".`);
        }
        const tenantId = tenantOf(mcpCtx);
        const audience = await resolveResourceAudience(mcpCtx);
        const doc = await config.knowledge.get(tenantId, docId);
        if (!doc || (audience === 'all' && doc.audience !== 'all')) {
          throw new RpcError(-32002, `Recurso não encontrado: "${uri}".`);
        }
        return {
          result: {
            contents: [
              {
                uri,
                mimeType: 'text/markdown',
                text: `# ${doc.title}\n\n${doc.content}`,
              },
            ],
          },
        };
      }

      case 'prompts/list': {
        return {
          result: {
            prompts: [...promptsByName.values()].map((p) => ({
              name: p.name,
              ...(p.title ? { title: p.title } : {}),
              ...(p.description ? { description: p.description } : {}),
              ...(p.args
                ? {
                    arguments: Object.entries(p.args).map(([name, arg]) => ({
                      name,
                      ...(arg.description ? { description: arg.description } : {}),
                      ...(arg.required ? { required: true } : {}),
                    })),
                  }
                : {}),
            })),
          },
        };
      }

      case 'prompts/get': {
        const name = typeof params.name === 'string' ? params.name : '';
        const prompt = promptsByName.get(name);
        if (!prompt) throw new RpcError(-32602, `Prompt desconhecido: "${name}".`);
        const raw = params.arguments && typeof params.arguments === 'object' ? (params.arguments as Record<string, unknown>) : {};
        const promptArgs: Record<string, string> = {};
        for (const [k, v] of Object.entries(raw)) {
          if (v !== undefined && v !== null) promptArgs[k] = String(v);
        }
        for (const [argName, def] of Object.entries(prompt.args ?? {})) {
          if (def.required && !promptArgs[argName]?.trim()) {
            throw new RpcError(-32602, `Argumento obrigatório ausente: "${argName}".`);
          }
        }
        const rendered = await prompt.render(promptArgs, mcpCtx);
        const messages = (typeof rendered === 'string' ? [{ role: 'user' as const, text: rendered }] : rendered).map((m) => ({
          role: m.role,
          content: { type: 'text', text: m.text },
        }));
        return {
          result: {
            ...(prompt.description ? { description: prompt.description } : {}),
            messages,
          },
        };
      }

      default:
        throw new RpcError(-32601, `Método MCP não suportado: "${req.method}".`);
    }
  }

  async function handleOne(
    raw: unknown,
    mcpCtx: TCtx,
    signal?: AbortSignal,
  ): Promise<{ response: JsonRpcSuccess | JsonRpcErrorResponse | null; protocolVersion?: string }> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { response: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Requisição JSON-RPC inválida.' } } };
    }
    const msg = raw as Record<string, unknown>;
    const hasId = Object.hasOwn(msg, 'id');
    const id = hasId && (typeof msg.id === 'string' || typeof msg.id === 'number' || msg.id === null) ? msg.id : null;
    if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' || !msg.method) {
      return { response: { jsonrpc: '2.0', id, error: { code: -32600, message: 'Requisição JSON-RPC 2.0 inválida.' } } };
    }
    // Notificações (sem `id`) são aceitas sem corpo de resposta (HTTP 202).
    if (!hasId) {
      return { response: null };
    }
    try {
      const { result, protocolVersion } = await dispatchMethod(msg as unknown as JsonRpcRequest, mcpCtx, signal);
      return {
        response: { jsonrpc: '2.0', id, result },
        ...(protocolVersion ? { protocolVersion } : {}),
      };
    } catch (error) {
      if (error instanceof RpcError) {
        return {
          response: {
            jsonrpc: '2.0',
            id,
            error: { code: error.code, message: error.message, ...(error.data !== undefined ? { data: error.data } : {}) },
          },
        };
      }
      report(error);
      return {
        response: {
          jsonrpc: '2.0',
          id,
          error: { code: -32603, message: 'Erro interno no servidor MCP.' },
        },
      };
    }
  }

  return {
    name: config.name,
    version,
    ...(config.oauth ? { oauth: config.oauth } : {}),

    async handle({ body, ctx, protocolVersion, origin, signal }) {
      const negotiated = negotiateVersion(protocolVersion);
      if (!isOriginAllowed(origin, config.allowedOrigins)) {
        return {
          status: 403,
          headers: { 'mcp-protocol-version': negotiated },
          body: { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Origin não permitida.' } },
        };
      }

      const mcpCtx = withMcpChannel(ctx);

      if (Array.isArray(body)) {
        if (body.length === 0) {
          return {
            status: 400,
            headers: { 'mcp-protocol-version': negotiated },
            body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Lote JSON-RPC vazio.' } },
          };
        }
        const responses: Array<JsonRpcSuccess | JsonRpcErrorResponse> = [];
        let versionHeader = negotiated;
        for (const item of body) {
          const out = await handleOne(item, mcpCtx, signal);
          if (out.protocolVersion) versionHeader = out.protocolVersion;
          if (out.response) responses.push(out.response);
        }
        if (responses.length === 0) {
          return { status: 202, body: null, headers: { 'mcp-protocol-version': versionHeader } };
        }
        return { status: 200, body: responses, headers: { 'mcp-protocol-version': versionHeader } };
      }

      const out = await handleOne(body, mcpCtx, signal);
      const versionHeader = out.protocolVersion ?? negotiated;
      if (!out.response) {
        return { status: 202, body: null, headers: { 'mcp-protocol-version': versionHeader } };
      }
      const isInvalid = 'error' in out.response && out.response.error.code === -32600;
      return {
        status: isInvalid ? 400 : 200,
        body: out.response,
        headers: { 'mcp-protocol-version': versionHeader },
      };
    },

    listTools: listToolsFor,
    callTool: callToolFor,

    oauthMetadata() {
      if (!config.oauth) return null;
      return {
        resource: config.oauth.resource,
        authorization_servers: config.oauth.authorizationServers,
        bearer_methods_supported: ['header'],
        ...(config.oauth.scopesSupported?.length ? { scopes_supported: config.oauth.scopesSupported } : {}),
      };
    },
  };
}
