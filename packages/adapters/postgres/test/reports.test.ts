import { createInMemoryReportStore, type ScheduledReport } from '@dolfinhos/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresReportStore, createReportsTableSQL } from '../src/index.js';

const url = process.env.DOLFINHOS_TEST_DATABASE_URL;

describe('relatórios no Postgres', () => {
  it('recusa nome de schema perigoso', () => {
    expect(() => createReportsTableSQL('x; y')).toThrow();
  });
});

describe.skipIf(!url)('relatórios no Postgres (real)', () => {
  const pool = new pg.Pool({ connectionString: url });
  const schema = `dolfinhos_reports_${Date.now()}`;
  const store = createPostgresReportStore({ client: pool, schema, keep: 2 });
  beforeAll(() => store.migrate());
  afterAll(async () => {
    await pool.query(`drop table if exists ${schema}.reports`);
    await pool.query(`drop schema if exists ${schema}`);
    await pool.end();
  });

  it('guarda os últimos de cada tarefa, igual à loja em memória', async () => {
    const memory = createInMemoryReportStore({ keep: 2 });
    const artifact = { kind: 'table' as const, title: 'Vendas', columns: [{ key: 'mes', label: 'Mês' }], rows: [{ mes: 'Nov' }] };
    const r = (id: string, at: string, over: Partial<ScheduledReport> = {}): ScheduledReport => ({
      id,
      tenantId: 't1',
      scheduleId: 'semanal',
      title: 'Semanal',
      at,
      status: 'completed',
      text: id,
      artifacts: [artifact],
      sessionId: 's',
      ...over,
    });
    const all = [
      r('a', '2026-12-01T10:00:00.000Z'),
      r('b', '2026-12-02T10:00:00.000Z'),
      r('c', '2026-12-03T10:00:00.000Z', { status: 'failed', error: 'x' }),
      r('d', '2026-12-03T11:00:00.000Z', { scheduleId: 'diario' }),
      r('e', '2026-12-03T12:00:00.000Z', { tenantId: null }),
    ];
    for (const x of all) {
      await store.save(x);
      await memory.save(x);
    }
    expect(await store.list({ tenantId: 't1' })).toEqual(await memory.list({ tenantId: 't1' }));
    expect(await store.list({ tenantId: null })).toEqual(await memory.list({ tenantId: null }));
    expect((await store.list({ tenantId: 't1', scheduleId: 'semanal', limit: 1 })).map((x) => x.id)).toEqual(['c']);
  });
});
