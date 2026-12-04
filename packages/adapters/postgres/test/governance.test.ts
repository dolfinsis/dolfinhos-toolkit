import pg from 'pg';
import { summarizeActivity } from '@dolfinhos/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGovernanceTablesSQL, createPostgresAuditStore, createPostgresSettingsStore } from '../src/index.js';

// Rode com DOLFINHOS_TEST_DATABASE_URL apontando para um banco descartável.
const url = process.env.DOLFINHOS_TEST_DATABASE_URL;

describe('createGovernanceTablesSQL', () => {
  it('recusa nome de schema perigoso', () => {
    expect(() => createGovernanceTablesSQL('x; select 1')).toThrow(/inválido/);
  });
});

describe.skipIf(!url)('configurações e auditoria (Postgres real)', () => {
  const pool = new pg.Pool({ connectionString: url });
  // Schema descartável, removido ao fim do teste.
  const schema = `dolfinhos_gov_${Date.now()}`;
  const settings = createPostgresSettingsStore({ client: pool, schema });
  const audit = createPostgresAuditStore({ client: pool, schema });

  beforeAll(() => settings.migrate());
  afterAll(async () => {
    await pool.query(`drop schema if exists ${schema} cascade`);
    await pool.end();
  });

  it('grava e lê as regras de uma empresa', async () => {
    expect(await settings.get('t1')).toBeNull();
    await settings.set('t1', { rules: [{ match: { kind: 'delete' }, mode: 'deny' }], instructions: 'curto' });
    const saved = await settings.set('t1', { rules: [{ match: { kind: 'delete' }, mode: 'ask' }], instructions: 'curto' });
    expect(saved).toMatchObject({ rules: [{ mode: 'ask' }], instructions: 'curto' });
    expect(await settings.get('t1')).toMatchObject({ rules: [{ match: { kind: 'delete' }, mode: 'ask' }] });
  });

  it('gravação parcial muda só as chaves dadas, e duas telas salvando juntas não se apagam', async () => {
    // Empresa nova: começa com regras vazias.
    expect(await settings.patch!('t3', { ai: { provider: 'anthropic', models: { assistente: 'claude-opus-5-5' } } })).toMatchObject({ rules: [], ai: { provider: 'anthropic' } });
    await Promise.all([
      settings.patch!('t3', { rules: [{ mode: 'deny', match: { kind: 'delete' } }], budget: { monthly: 50 } }),
      settings.patch!('t3', { ai: { provider: 'openai', models: { assistente: 'gpt-6-sol' } } }),
    ]);
    expect(await settings.get('t3')).toMatchObject({ rules: [{ mode: 'deny' }], budget: { monthly: 50 }, ai: { provider: 'openai' } });
    await settings.patch!('t3', { budget: null, ai: null });
    const after = await settings.get('t3');
    expect(after).toMatchObject({ rules: [{ mode: 'deny' }] });
    expect(after).not.toHaveProperty('budget');
    expect(after).not.toHaveProperty('ai');
  });

  it('registra e lista a auditoria por empresa, mais recente primeiro', async () => {
    const base = {
      tenantId: 't1',
      actor: { type: 'user' as const, id: 'ana' },
      channel: 'app',
      sessionId: 's1',
      runId: 'r1',
      agentId: 'a',
      toolCallId: 'c',
      kind: 'create' as const,
      risk: 'medium' as const,
      input: { nome: 'Zé' },
      decision: 'approved' as const,
      status: 'success' as const,
    };
    await audit.append({ ...base, id: 'a1', at: '2026-12-01T10:00:00.000Z', capability: 'criar_contato' });
    await audit.append({ ...base, id: 'a2', at: '2026-12-01T11:00:00.000Z', capability: 'excluir_contato', rule: 'r', error: 'x', decidedBy: { type: 'user', id: 'bia' } });
    await audit.append({ ...base, id: 'a3', at: '2026-12-01T12:00:00.000Z', capability: 'outro', tenantId: 't2' });

    const list = await audit.list({ tenantId: 't1' });
    expect(list.map((r) => r.id)).toEqual(['a2', 'a1']);
    expect(list[1]).toMatchObject({ actor: { type: 'user', id: 'ana' }, input: { nome: 'Zé' }, decision: 'approved' });
    expect(list[0]).toMatchObject({ rule: 'r', error: 'x' });
    expect((await audit.list({ tenantId: 't1', capability: 'criar_contato' })).map((r) => r.id)).toEqual(['a1']);
    expect((await audit.list({ tenantId: 't1', before: '2026-12-01T10:30:00.000Z' })).map((r) => r.id)).toEqual(['a1']);

    // Ações por operador, iguais à soma em memória.
    const extra = [
      { ...base, id: 'b1', at: '2026-12-02T10:00:00.000Z', capability: 'x', operatorId: 'marina', decision: 'auto' as const },
      { ...base, id: 'b2', at: '2026-12-02T10:01:00.000Z', capability: 'x', operatorId: 'marina', decision: 'rejected' as const, status: 'rejected' as const },
      { ...base, id: 'b3', at: '2026-12-02T10:02:00.000Z', capability: 'x', operatorId: 'marina', decision: 'failed' as const, status: 'error' as const },
      { ...base, id: 'b4', at: '2026-12-02T10:03:00.000Z', capability: 'x', operatorId: 'marina', tenantId: 't2' },
    ];
    for (const r of extra) await audit.append(r);
    const range = { tenantId: 't1', from: '2026-12-01T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z' };
    expect(await audit.activity!(range)).toEqual(summarizeActivity(extra.filter((r) => r.tenantId === 't1')));
    expect((await audit.list({ tenantId: 't1', limit: 1 }))[0]).toMatchObject({ operatorId: 'marina' });
  });
});
