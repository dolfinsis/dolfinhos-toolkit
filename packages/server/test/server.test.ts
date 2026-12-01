import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createInMemoryAdapter, createPod, createSSEParser, defineTool, type DolfinhosEvent } from '@dolfinhos/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { scriptedModel } from '../../core/test/helpers.js';
import { createDolfinhosHandler, toFetchHandler, toNodeHandler } from '../src/index.js';

type Ctx = { tenantId: string; userId: string };

async function readEvents(response: Response) {
  const events: DolfinhosEvent[] = [];
  const parser = createSSEParser((e) => events.push(e));
  const decoder = new TextDecoder();
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) parser.feed(decoder.decode(chunk, { stream: true }));
  parser.end();
  return events;
}

function setup(steps: Parameters<typeof scriptedModel>[0]) {
  const execute = vi.fn(async ({ id }: { id: string }) => ({ closed: id }));
  const fechar = defineTool({
    name: 'fechar',
    description: 'Fecha o ticket',
    parameters: z.object({ id: z.string() }),
    requiresApproval: true,
    execute,
  });
  const pod = createPod<Ctx>({
    name: 'p',
    entryAgentId: 'a',
    agents: [{ id: 'a', name: 'Agente', model: scriptedModel(steps), systemPrompt: 's', tools: [fechar] }],
  });
  const memory = createInMemoryAdapter();
  const handler = createDolfinhosHandler({ pod, memory, heartbeatMs: 10 });
  const users: Record<string, Ctx> = { ana: { tenantId: 't1', userId: 'ana' }, bia: { tenantId: 't1', userId: 'bia' } };
  const fetchHandler = toFetchHandler(handler, {
    getContext: (req) => users[req.headers.get('x-user') ?? ''] ?? null,
  });
  const call = (user: string, body?: unknown, query = '') =>
    fetchHandler(
      new Request(`http://x/api/dolfinhos${query}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'x-user': user, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  return { call, execute, memory, handler };
}

describe('fetch handler', () => {
  it('responde em SSE, grava a sessão e devolve o histórico', async () => {
    const { call } = setup([{ text: 'Olá, Ana.' }]);
    const response = await call('ana', { message: 'oi', context: { screen: 'ticket', ticketId: 'T-1' } });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const events = await readEvents(response);
    expect(events.map((e) => e.type)).toEqual(['run.started', 'agent.active', 'text.delta', 'run.completed']);
    const sessionId = (events[0] as { sessionId: string }).sessionId;

    const history = await call('ana', undefined, `?sessionId=${sessionId}`);
    expect(await history.json()).toMatchObject({
      sessionId,
      activeAgent: { id: 'a', name: 'Agente' },
      messages: [
        { role: 'user', text: 'oi' },
        { role: 'assistant', text: 'Olá, Ana.', agentName: 'Agente' },
      ],
      pendingApproval: null,
    });
  });

  it('exige autenticação e esconde sessões de outro usuário', async () => {
    const { call } = setup([{ text: 'ok' }]);
    expect((await call('ninguem', { message: 'oi' })).status).toBe(401);

    const events = await readEvents(await call('ana', { message: 'oi' }));
    const sessionId = (events[0] as { sessionId: string }).sessionId;
    expect((await call('bia', { sessionId, message: 'posso ver?' })).status).toBe(404);
    expect((await call('bia', undefined, `?sessionId=${sessionId}`)).status).toBe(404);
  });

  it('valida o corpo da requisição', async () => {
    const { call } = setup([]);
    expect((await call('ana', {})).status).toBe(400);
    expect((await call('ana', { message: '   ' })).status).toBe(400);
    expect((await call('ana', { message: 'x', approval: { executionId: 'e', approved: true } })).status).toBe(400);
    expect((await call('ana', { message: 'x', context: { big: 'a'.repeat(20_000) } })).status).toBe(400);
  });

  it('dois cliques em Aprovar executam a tool uma vez só', async () => {
    const { call, execute } = setup([{ toolCalls: [{ name: 'fechar', input: { id: 'T-1' } }] }, { text: 'Fechado.' }]);
    const first = await readEvents(await call('ana', { message: 'fecha o T-1' }));
    expect(first.map((e) => e.type)).toEqual(['run.started', 'agent.active', 'tool.approval_required', 'run.completed']);
    const { sessionId } = first[0] as { sessionId: string };
    const { executionId } = first[2] as { executionId: string };

    const history = await (await call('ana', undefined, `?sessionId=${sessionId}`)).json();
    expect(history.pendingApproval).toMatchObject({ executionId, toolName: 'fechar', description: 'Fecha o ticket' });

    const approval = { sessionId, approval: { executionId, approved: true } };
    const [a, b] = await Promise.all([call('ana', approval), call('ana', approval)]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);

    const ok = a.status === 200 ? a : b;
    const events = await readEvents(ok);
    expect(events.map((e) => e.type)).toEqual(['run.started', 'agent.active', 'tool.calling', 'tool.result', 'text.delta', 'run.completed']);
    expect(execute).toHaveBeenCalledOnce();

    // Aprovar de novo depois de decidido não roda nada.
    expect((await call('ana', approval)).status).toBe(409);
    expect(execute).toHaveBeenCalledOnce();
  });
});

describe('node handler', () => {
  let close: (() => void) | undefined;
  afterEach(() => close?.());

  it('serve SSE por um servidor http real', async () => {
    const { handler } = setup([{ text: 'via node' }]);
    const server = createServer(
      toNodeHandler(handler, { getContext: (req) => (req.headers['x-user'] === 'ana' ? { tenantId: 't1', userId: 'ana' } : null) }),
    );
    await new Promise<void>((resolve) => server.listen(0, resolve));
    close = () => server.close();
    const { port } = server.address() as AddressInfo;

    const response = await fetch(`http://127.0.0.1:${port}/`, {
      method: 'POST',
      headers: { 'x-user': 'ana', 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'oi' }),
    });
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const events = await readEvents(response);
    expect(events.find((e) => e.type === 'text.delta')).toMatchObject({ chunk: 'via node' });
    expect(events.at(-1)).toMatchObject({ type: 'run.completed' });

    const unauthorized = await fetch(`http://127.0.0.1:${port}/`, { method: 'POST', body: '{}' });
    expect(unauthorized.status).toBe(401);
  });
});

describe('regressões', () => {
  it('uma segunda mensagem durante a execução recebe 409 e não quebra a sessão', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = defineTool({ name: 'lenta', kind: 'read', description: 'l', parameters: z.object({}), execute: async () => gate.then(() => 'ok') });
    const pod = createPod<Ctx>({
      name: 'p',
      entryAgentId: 'a',
      agents: [{ id: 'a', name: 'A', model: scriptedModel([{ toolCalls: [{ name: 'lenta', input: {} }] }, { text: 'pronto' }, { text: 'segunda' }]), systemPrompt: 's', tools: [slow] }],
    });
    const handler = createDolfinhosHandler({ pod, memory: createInMemoryAdapter() });
    const ctx = { tenantId: 't', userId: 'u' };

    const first = await handler.handle({ body: { message: 'vai' }, ctx });
    if (!first.ok) throw new Error('esperava 200');
    const reader = first.stream.getReader();
    const decoder = new TextDecoder();
    const { value } = await reader.read();
    const sessionId = /"sessionId":"([^"]+)"/.exec(decoder.decode(value))![1]!;

    const second = await handler.handle({ body: { sessionId, message: 'e aí?' }, ctx });
    expect(second).toMatchObject({ ok: false, status: 409, error: { code: 'conflict' } });

    release();
    while (!(await reader.read()).done);
    const third = await handler.handle({ body: { sessionId, message: 'e aí?' }, ctx });
    expect(third.ok).toBe(true);
    if (third.ok) {
      const events = await readEvents(new Response(third.stream));
      expect(events.at(-1)).toMatchObject({ type: 'run.completed' });
    }
  });

  it('recusa contexto sem dono, a menos que sessões anônimas sejam permitidas', async () => {
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model: scriptedModel([]), systemPrompt: 's' }] });
    const strict = createDolfinhosHandler({ pod, memory: createInMemoryAdapter() });
    await expect(strict.handle({ body: { message: 'oi' }, ctx: { user: { id: 'u' } } })).rejects.toThrow(/dono da sessão/);
    const scoped = createDolfinhosHandler({ pod, memory: createInMemoryAdapter(), owner: (c) => ({ tenantId: null, userId: String((c.user as { id: string }).id) }) });
    expect((await scoped.handle({ body: { message: 'oi' }, ctx: { user: { id: 'u' } } })).ok).toBe(true);
  });

  it('o adaptador Node responde 500 em vez de derrubar o processo', async () => {
    const { handler } = setup([]);
    const onError = vi.fn();
    const server = createServer(
      toNodeHandler(handler, {
        getContext: () => {
          throw new Error('auth fora do ar');
        },
        onError,
      }),
    );
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/`, { method: 'POST', body: '{}' });
    server.close();
    expect(response.status).toBe(500);
    expect(onError).toHaveBeenCalledOnce();
  });

  it('o adaptador Fetch recusa corpo grande demais', async () => {
    const { call } = setup([]);
    const response = await call('ana', { message: 'x'.repeat(1_100_000) });
    expect(response.status).toBe(413);
  });
});
