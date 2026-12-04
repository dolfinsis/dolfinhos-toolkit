import { summarizeUsage, type UsageRecord } from '@dolfinhos/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresUsageStore } from '../src/index.js';

const url = process.env.DOLFINHOS_TEST_DATABASE_URL;

describe.skipIf(!url)('uso no Postgres (real)', () => {
  const pool = new pg.Pool({ connectionString: url });
  const schema = `dolfinhos_usage_${Date.now()}`;
  const store = createPostgresUsageStore({ client: pool, schema });
  beforeAll(() => store.migrate());
  afterAll(async () => {
    await pool.query(`drop table if exists ${schema}.usage`);
    await pool.query(`drop schema if exists ${schema}`);
    await pool.end();
  });

  const rec = (over: Partial<UsageRecord>): UsageRecord => ({
    id: crypto.randomUUID(),
    at: '2026-12-01T10:00:00.000Z',
    tenantId: 't1',
    sessionId: 's1',
    runId: 'r1',
    pod: 'app',
    channel: 'app',
    actor: { type: 'user', id: 'ana' },
    model: 'deepseek:flash',
    calls: 2,
    inputTokens: 100,
    cachedInputTokens: 20,
    outputTokens: 50,
    cost: 0.5,
    ...over,
  });

  it('resume igual à soma em memória, por dia, modelo e canal', async () => {
    const records = [
      rec({}),
      rec({ runId: 'r2', at: '2026-12-02T23:59:00.000Z', model: 'deepseek:pro', cost: 1.25 }),
      rec({ runId: 'r3', channel: 'bot', pod: 'bot', cost: null }),
      rec({ tenantId: 't2', runId: 'r4' }),
      rec({ runId: 'r5', at: '2026-11-30T23:00:00.000Z' }),
    ];
    await store.append(records);
    const query = { tenantId: 't1', from: '2026-12-01T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z' };
    const fromDb = await store.summary(query);
    const expected = summarizeUsage(records.filter((r) => r.tenantId === 't1' && r.at >= query.from && r.at < query.to));
    expect(fromDb).toEqual(expected);
    expect(fromDb.total).toMatchObject({ runs: 3, calls: 6, cost: 1.75, unpricedCalls: 2 });

    // Uso de um operador, para os limites dele.
    await store.append([rec({ runId: 'r6', operatorId: 'marina', cost: 0.3, calls: 4 })]);
    expect(await store.totalCost!({ ...query, operatorId: 'marina' })).toBeCloseTo(0.3);
    expect((await store.summary({ ...query, operatorId: 'marina' })).total.calls).toBe(4);
    expect(await store.totalCost!({ ...query, operatorId: 'outro' })).toBe(0);
  });
});
