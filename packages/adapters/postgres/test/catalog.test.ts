import { defineTool, syncCatalog } from '@dolfinhos/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createCatalogTableSQL, createPostgresCatalogStore } from '../src/index.js';

const url = process.env.DOLFINHOS_TEST_DATABASE_URL;

describe('foto das capacidades no Postgres', () => {
  it('recusa nome de schema perigoso', () => {
    expect(() => createCatalogTableSQL('x; y')).toThrow();
  });
});

describe.skipIf(!url)('foto das capacidades no Postgres (real)', () => {
  const pool = new pg.Pool({ connectionString: url });
  const schema = `dolfinhos_catalog_${Date.now()}`;
  const store = createPostgresCatalogStore({ client: pool, schema });
  beforeAll(() => store.migrate());
  afterAll(async () => {
    await pool.query(`drop table if exists ${schema}.catalog`);
    await pool.query(`drop schema if exists ${schema}`);
    await pool.end();
  });

  it('guarda a foto e o histórico entre subidas', async () => {
    const t = (name: string, kind: 'read' | 'delete' = 'read') => defineTool({ name, kind, description: 'x', parameters: z.object({}), execute: () => null });
    expect(await syncCatalog(store, [t('a'), t('b')])).toBeNull();
    const diff = await syncCatalog(store, [t('a', 'delete'), t('c')]);
    expect(diff).toMatchObject({ added: ['c'], removed: ['b'], changed: [{ name: 'a', fields: ['kind', 'risk'] }] });
    expect((await store.get())!.history).toEqual([diff]);
  });
});
