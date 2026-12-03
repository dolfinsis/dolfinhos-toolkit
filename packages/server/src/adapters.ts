import type { IncomingMessage, ServerResponse } from 'node:http';
import { SSE_HEADERS, type Dolfinhos, type HandleResult, type HistoryResult } from './client.js';
import type { McpHandleResult, McpServer } from './mcp.js';

/** O que os adaptadores HTTP usam do cliente. */
type DolfinhosHandler<TCtx extends object> = Pick<Dolfinhos<TCtx>, 'handle' | 'history'>;

type MaybePromise<T> = T | Promise<T>;

const UNAUTHORIZED = { error: { code: 'unauthorized', message: 'Não autenticado.' } };
const MAX_BODY = 1_000_000;

// --- Fetch API (Next.js App Router, Hono, Bun, Deno, Workers) --------------

/** Converte o resultado do `handle` em `Response`. */
export function toResponse(result: HandleResult | HistoryResult): Response {
  if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
  if ('snapshot' in result) return Response.json(result.snapshot);
  return new Response(result.stream, { status: 200, headers: SSE_HEADERS });
}

export interface FetchHandlerOptions<TCtx extends object> {
  /** Autentica a requisição e monta o contexto seguro. `null` responde 401. */
  getContext(request: Request): MaybePromise<TCtx | null>;
}

/**
 * Handler `(Request) => Response`.
 * - `POST`: corpo JSON `{ sessionId?, message | approval, context? }`, responde SSE.
 * - `GET ?sessionId=`: histórico da sessão em JSON.
 */
export function toFetchHandler<TCtx extends object>(handler: DolfinhosHandler<TCtx>, options: FetchHandlerOptions<TCtx>) {
  return async (request: Request): Promise<Response> => {
    const ctx = await options.getContext(request);
    if (!ctx) return Response.json(UNAUTHORIZED, { status: 401 });

    if (request.method === 'GET') {
      const sessionId = new URL(request.url).searchParams.get('sessionId');
      if (!sessionId) return Response.json({ error: { code: 'bad_request', message: 'Informe sessionId.' } }, { status: 400 });
      return toResponse(await handler.history({ sessionId, ctx }));
    }

    const text = await request.text();
    if (text.length > MAX_BODY) {
      return Response.json({ error: { code: 'bad_request', message: 'Corpo grande demais.' } }, { status: 413 });
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return Response.json({ error: { code: 'bad_request', message: 'Corpo JSON inválido.' } }, { status: 400 });
    }
    return toResponse(await handler.handle({ body, ctx }));
  };
}

// --- Node http (Express, Fastify via reply.raw, NestJS) --------------------

/**
 * Escreve o resultado numa `ServerResponse` do Node, respeitando backpressure
 * e cancelando a execução se o cliente desconectar.
 */
export async function sendNodeResponse(res: ServerResponse, result: HandleResult | HistoryResult): Promise<void> {
  if (!result.ok || 'snapshot' in result) {
    const payload = result.ok ? result.snapshot : { error: result.error };
    res.writeHead(result.status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(payload));
    return;
  }

  res.writeHead(200, SSE_HEADERS);
  res.flushHeaders?.();
  const reader = result.stream.getReader();
  const onClose = () => {
    if (!res.writableFinished) void reader.cancel();
  };
  res.on('close', onClose);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(value)) {
        await new Promise<void>((resolve) => {
          const resume = () => {
            res.off('drain', resume);
            res.off('close', resume);
            resolve();
          };
          res.once('drain', resume);
          res.once('close', resume);
        });
      }
      if (res.destroyed) break;
    }
  } finally {
    res.off('close', onClose);
    if (!res.writableEnded) res.end();
  }
}

export interface NodeHandlerOptions<TCtx extends object, TReq extends IncomingMessage> {
  /** Autentica a requisição e monta o contexto seguro. `null` responde 401. */
  getContext(req: TReq): MaybePromise<TCtx | null>;
  /** Erros inesperados (o cliente recebe 500). */
  onError?: (error: unknown) => void;
}

/**
 * Middleware `(req, res)` para Express e servidores Node. Usa `req.body` se um
 * body-parser já rodou; senão lê o corpo da requisição.
 */
export function toNodeHandler<TCtx extends object, TReq extends IncomingMessage = IncomingMessage>(
  handler: DolfinhosHandler<TCtx>,
  options: NodeHandlerOptions<TCtx, TReq>,
) {
  return async (req: TReq, res: ServerResponse): Promise<void> => {
    // Express 4 e o http do Node ignoram promessas rejeitadas: um erro aqui
    // (banco fora, getContext que lança) derrubaria o processo.
    try {
      await serve(req, res);
    } catch (error) {
      options.onError?.(error);
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: { code: 'internal_error', message: 'Erro interno.' } }));
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  };

  async function serve(req: TReq, res: ServerResponse) {
    const ctx = await options.getContext(req);
    if (!ctx) {
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(UNAUTHORIZED));
      return;
    }

    if (req.method === 'GET') {
      const sessionId = new URL(req.url ?? '/', 'http://localhost').searchParams.get('sessionId');
      if (!sessionId) {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: { code: 'bad_request', message: 'Informe sessionId.' } }));
        return;
      }
      await sendNodeResponse(res, await handler.history({ sessionId, ctx }));
      return;
    }

    let body = (req as { body?: unknown }).body;
    if (body === undefined) {
      try {
        body = await readJson(req, MAX_BODY);
      } catch {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: { code: 'bad_request', message: 'Corpo JSON inválido.' } }));
        return;
      }
    }
    await sendNodeResponse(res, await handler.handle({ body, ctx }));
  }
}

async function readJson(req: IncomingMessage, limit = 1_000_000): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error('Corpo grande demais.');
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// --- MCP Streamable HTTP (Fetch e Node) ------------------------------------

function mcpUnauthorizedHeaders(mcp: Pick<McpServer<any>, 'oauth'>): Record<string, string> {
  if (!mcp.oauth) return {};
  const metaUrl = mcp.oauth.resourceMetadataUrl ?? `${mcp.oauth.resource.replace(/\/$/, '')}/.well-known/oauth-protected-resource`;
  return { 'www-authenticate': `Bearer resource_metadata="${metaUrl}"` };
}

/** Converte o resultado de `mcp.handle()` em `Response` (Fetch API). */
export function toMcpResponse(result: McpHandleResult): Response {
  if (result.status === 202 || result.body === null) {
    return new Response(null, { status: result.status, headers: result.headers });
  }
  return Response.json(result.body, { status: result.status, headers: result.headers });
}

/**
 * Handler `(Request) => Response` para o endpoint MCP Streamable HTTP stateless
 * (Next.js App Router, Hono, Bun, Deno, Workers).
 */
export function toFetchMcpHandler<TCtx extends object>(mcp: McpServer<TCtx>, options: FetchHandlerOptions<TCtx>) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== 'POST') {
      return Response.json(
        { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Use POST para requisições MCP.' } },
        { status: 405, headers: { allow: 'POST' } },
      );
    }

    const ctx = await options.getContext(request);
    if (!ctx) {
      return Response.json(UNAUTHORIZED, { status: 401, headers: mcpUnauthorizedHeaders(mcp) });
    }

    const text = await request.text();
    if (text.length > MAX_BODY) {
      return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Corpo grande demais.' } }, { status: 413 });
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Corpo JSON inválido.' } }, { status: 400 });
    }

    const result = await mcp.handle({
      body,
      ctx,
      protocolVersion: request.headers.get('mcp-protocol-version'),
      origin: request.headers.get('origin'),
      signal: request.signal,
    });
    return toMcpResponse(result);
  };
}

/** Escreve o resultado de `mcp.handle()` numa `ServerResponse` do Node. */
export function sendNodeMcpResponse(res: ServerResponse, result: McpHandleResult): void {
  if (result.status === 202 || result.body === null) {
    res.writeHead(result.status, result.headers);
    res.end();
    return;
  }
  res.writeHead(result.status, { 'content-type': 'application/json; charset=utf-8', ...result.headers });
  res.end(JSON.stringify(result.body));
}

/**
 * Middleware `(req, res)` para o endpoint MCP Streamable HTTP em Express,
 * Fastify (`reply.raw`), Node `http` e NestJS.
 */
export function toNodeMcpHandler<TCtx extends object, TReq extends IncomingMessage = IncomingMessage>(
  mcp: McpServer<TCtx>,
  options: NodeHandlerOptions<TCtx, TReq>,
) {
  return async (req: TReq, res: ServerResponse): Promise<void> => {
    try {
      if (req.method !== 'POST') {
        res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: 'POST' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Use POST para requisições MCP.' } }));
        return;
      }

      const ctx = await options.getContext(req);
      if (!ctx) {
        res.writeHead(401, { 'content-type': 'application/json; charset=utf-8', ...mcpUnauthorizedHeaders(mcp) });
        res.end(JSON.stringify(UNAUTHORIZED));
        return;
      }

      let body = (req as { body?: unknown }).body;
      if (body === undefined) {
        try {
          body = await readJson(req, MAX_BODY);
        } catch {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Corpo JSON inválido.' } }));
          return;
        }
      }

      const abort = new AbortController();
      const onClose = () => {
        if (!res.writableFinished) abort.abort();
      };
      res.on('close', onClose);
      try {
        const protocolHeader = req.headers['mcp-protocol-version'];
        const originHeader = req.headers.origin;
        const result = await mcp.handle({
          body,
          ctx,
          protocolVersion: typeof protocolHeader === 'string' ? protocolHeader : null,
          origin: typeof originHeader === 'string' ? originHeader : null,
          signal: abort.signal,
        });
        sendNodeMcpResponse(res, result);
      } finally {
        res.off('close', onClose);
      }
    } catch (error) {
      options.onError?.(error);
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Erro interno no servidor MCP.' } }));
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  };
}
