import { SessionConflictError, type SessionState } from '@dolfinhos/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresAdapter, createSessionsTableSQL } from '../src/index.js';

// Rode com DOLFINHOS_TEST_DATABASE_URL apontando para um banco descartável.
const url = process.env.DOLFINHOS_TEST_DATABASE_URL;

describe('createSessionsTableSQL', () => {
  it('recusa nomes de tabela perigosos', () => {
    expect(() => createSessionsTableSQL('x; drop table users')).toThrow(/inválido/);
    const sql = createSessionsTableSQL('ai.sessions');
    expect(sql).toContain('create schema if not exists ai;');
    expect(sql).toContain('create table if not exists ai.sessions');
    expect(sql).toContain('create index if not exists ai_sessions_owner_idx on ai.sessions');
  });
});

describe.skipIf(!url)('createPostgresAdapter (Postgres real)', () => {
  const pool = new pg.Pool({ connectionString: url });
  const table = `dolfinhos_test_${Date.now()}`;
  const memory = createPostgresAdapter({ client: pool, table });

  beforeAll(() => memory.migrate());
  afterAll(async () => {
    await pool.query(`drop table if exists ${table}`);
    await pool.end();
  });

  const base: SessionState = {
    id: 's1',
    tenantId: 't1',
    userId: 'u1',
    activeAgentId: 'triagem',
    messages: [{ role: 'user', content: 'oi' }],
    pending: null,
    runningUntil: null,
    version: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  it('cria, lê e atualiza com controle de versão', async () => {
    const created = await memory.save(base, 0);
    expect(created.version).toBe(1);
    await expect(memory.save(base, 0)).rejects.toBeInstanceOf(SessionConflictError);

    const pending = {
      executionId: 'e1',
      call: { agentId: 'n2', toolCallId: 'c1', toolName: 'fechar', input: { id: 'T-1' } },
      queue: [],
    };
    const agents = [{ id: 'especialista-1', name: 'Especialista', objective: 'x', capabilities: ['a'], parentId: 'orquestrador' }];
    const plan = { id: 'p1', steps: [{ description: 'd', capabilities: ['a'], times: 2 }], remaining: { a: 1 }, covers: ['create' as const] };
    const updated = await memory.save({ ...created, activeAgentId: 'n2', pending, agents, plan }, 1);
    expect(updated.version).toBe(2);
    await expect(memory.save({ ...created }, 1)).rejects.toBeInstanceOf(SessionConflictError);

    const loaded = await memory.load('s1');
    expect(loaded).toMatchObject({ activeAgentId: 'n2', pending, messages: base.messages, version: 2, tenantId: 't1', agents, plan });

    await memory.delete('s1');
    expect(await memory.load('s1')).toBeNull();
  });

  it('só uma de duas gravações concorrentes vence', async () => {
    const created = await memory.save({ ...base, id: 's2' }, 0);
    const results = await Promise.allSettled([memory.save(created, 1), memory.save(created, 1)]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  });

  it('guarda pod, ator, canal e dados da sessão; lista pendências por empresa', async () => {
    const pending = { executionId: 'e9', call: { agentId: 'b', toolCallId: 'c9', toolName: 'mover', input: {} }, queue: [] };
    const actor = { type: 'service' as const, id: 'assistente', tenantId: 't9' };
    await memory.save({ ...base, id: 'b1', tenantId: 't9', pod: 'bot', actor, channel: 'bot', meta: { conversa: 'c1' }, pending }, 0);
    await memory.save({ ...base, id: 'b2', tenantId: 't9' }, 0);
    await memory.save({ ...base, id: 'b3', tenantId: 't8', pending }, 0);

    const listed = await memory.listPending!('t9', 10);
    expect(listed.map((s) => s.id)).toEqual(['b1']);
    expect(listed[0]).toMatchObject({ pod: 'bot', actor, channel: 'bot', meta: { conversa: 'c1' }, pending });
    expect((await memory.listPending!(null, 10)).length).toBe(0);
  });
});
