import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultChief, ensureChief, OperatorConflictError } from '@dolfinhos/core';
import { createPostgresOperatorStore } from '../src/index.js';

const url = process.env.DOLFINHOS_TEST_DATABASE_URL;

describe.skipIf(!url)('operadores no Postgres (real)', () => {
  const pool = new pg.Pool({ connectionString: url });
  const schema = `dolfinhos_op_${Date.now()}`;
  const store = createPostgresOperatorStore({ client: pool, schema });
  beforeAll(() => store.migrate());
  afterAll(async () => {
    await pool.query(`drop schema if exists ${schema} cascade`);
    await pool.end();
  });

  it('cria uma vez, edita com versão, separa empresas', async () => {
    const [a, b] = await Promise.all([ensureChief(store, 't1'), ensureChief(store, 't1')]);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ id: 'chefe', tenantId: 't1', version: 1, status: 'active', avatar: { shape: 'square' } });
    await expect(store.save(defaultChief('t1'))).rejects.toBeInstanceOf(OperatorConflictError);

    const edited = await store.save({ ...a, name: 'Dolfo', status: 'paused' }, 1);
    expect(edited).toMatchObject({ name: 'Dolfo', status: 'paused', version: 2, createdAt: a.createdAt });
    await expect(store.save({ ...a, name: 'velho' }, 1)).rejects.toBeInstanceOf(OperatorConflictError);

    await ensureChief(store, null);
    expect((await store.list('t1')).map((o) => o.name)).toEqual(['Dolfo']);
    expect(await store.get(null, 'chefe')).toMatchObject({ tenantId: null, name: 'Dolfinho' });
  });
});
