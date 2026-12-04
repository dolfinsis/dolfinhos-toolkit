import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createJobsTableSQL, createPostgresJobQueue } from '../src/index.js';

const url = process.env.DOLFINHOS_TEST_DATABASE_URL;

describe('SQL da fila', () => {
  it('recusa schema inválido', () => {
    expect(createJobsTableSQL('dolfinhos')).toContain('key text unique');
    expect(() => createJobsTableSQL('x; drop')).toThrow();
  });
});

describe.skipIf(!url)('fila no Postgres (real)', () => {
  const pool = new pg.Pool({ connectionString: url });
  const schema = `dolfinhos_q_${Date.now()}`;
  const queue = createPostgresJobQueue({ client: pool, schema });
  beforeAll(() => queue.migrate());
  afterAll(async () => {
    await pool.query(`drop schema if exists ${schema} cascade`);
    await pool.end();
  });

  it('idempotência, dois workers sem pegar o mesmo, repetição e limpeza', async () => {
    const a = await queue.enqueue({ type: 'chat', tenantId: 't1', payload: { n: 1 }, key: 'k1', maxAttempts: 2 });
    expect((await queue.enqueue({ type: 'chat', tenantId: 't1', payload: { n: 2 }, key: 'k1' })).job.id).toBe(a.job.id);
    await queue.enqueue({ type: 'chat', tenantId: null, payload: { n: 3 } });
    await queue.enqueue({ type: 'chat', tenantId: 't1', payload: {}, runAt: new Date(Date.now() + 60_000) });

    const [w1, w2] = await Promise.all([queue.claim({ worker: 'w1', limit: 1 }), queue.claim({ worker: 'w2', limit: 1 })]);
    expect(w1).toHaveLength(1);
    expect(w2).toHaveLength(1);
    expect(w1[0]!.id).not.toBe(w2[0]!.id);
    expect(await queue.claim({ worker: 'w3' })).toEqual([]);

    await queue.fail(a.job.id, 'caiu', new Date(Date.now() - 1000));
    expect((await queue.claim({ worker: 'w3' }))[0]).toMatchObject({ id: a.job.id, attempts: 2, lastError: 'caiu', payload: { n: 1 } });
    await queue.fail(a.job.id, 'de novo', null);
    await queue.complete(w1[0]!.id === a.job.id ? w2[0]!.id : w1[0]!.id);
    expect((await queue.list({ tenantId: 't1', status: 'failed' })).map((j) => j.id)).toEqual([a.job.id]);
    expect(await queue.list({ tenantId: null })).toHaveLength(1);
    expect(await queue.prune(new Date(Date.now() + 1000))).toBe(2);
  });
});
