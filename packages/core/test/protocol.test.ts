import { describe, expect, it } from 'vitest';
import { createInMemoryAdapter, createSSEParser, encodeSSE, SessionConflictError, type DolfinhosEvent } from '../src/index.js';

describe('SSE', () => {
  it('decodifica eventos partidos em qualquer fronteira, com \\r\\n e heartbeats', () => {
    const events: DolfinhosEvent[] = [
      { type: 'agent.active', agentId: 'a', agentName: 'Agente A' },
      { type: 'text.delta', agentId: 'a', chunk: 'linha 1\nlinha 2 — ação' },
      { type: 'run.completed', status: 'completed', usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 }, durationMs: 5 },
    ];
    const wire = (': ping\n\n' + events.map(encodeSSE).join('')).replace(/\n/g, '\r\n');

    for (const size of [1, 2, 3, 7, wire.length]) {
      const received: DolfinhosEvent[] = [];
      const parser = createSSEParser((e) => received.push(e));
      for (let i = 0; i < wire.length; i += size) parser.feed(wire.slice(i, i + size));
      parser.end();
      expect(received).toEqual(events);
    }
  });
});

describe('createInMemoryAdapter', () => {
  it('controla versão para impedir gravação concorrente', async () => {
    const memory = createInMemoryAdapter();
    const base = {
      id: 's1',
      tenantId: 't',
      userId: 'u',
      activeAgentId: 'a',
      messages: [],
      pending: null,
      runningUntil: null,
      version: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const saved = await memory.save(base, 0);
    expect(saved.version).toBe(1);
    await expect(memory.save(base, 0)).rejects.toBeInstanceOf(SessionConflictError);
    await memory.save(saved, 1);
    expect((await memory.load('s1'))?.version).toBe(2);
  });
});
