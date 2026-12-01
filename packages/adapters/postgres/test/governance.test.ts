import pg from 'pg';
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
  });
});
