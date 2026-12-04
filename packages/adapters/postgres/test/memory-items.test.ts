import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { restrictionRules, TENANT_SCOPE, type MemoryItemInput } from '@dolfinhos/core';
import { createMemoryItemsTableSQL, createPostgresMemoryItemStore } from '../src/index.js';

const url = process.env.DOLFINHOS_TEST_DATABASE_URL;

const item = (overrides: Partial<MemoryItemInput> = {}): MemoryItemInput => ({
  tenantId: 't1',
  kind: 'procedure',
  scope: TENANT_SCOPE,
  audience: 'internal',
  title: 'Reembolso',
  text: 'Conferir a nota fiscal\nAbrir chamado no financeiro\nAvisar o cliente',
  status: 'active',
  expiresAt: null,
  createdBy: { type: 'user', id: 'ana' },
  ...overrides,
});

describe('SQL da memória de processos', () => {
  it('só liga o pgvector quando pedido e recusa nomes inválidos', () => {
    expect(createMemoryItemsTableSQL('dolfinhos')).not.toContain('extension');
    expect(createMemoryItemsTableSQL('dolfinhos', 1536)).toContain('embedding vector(1536)');
    expect(() => createMemoryItemsTableSQL('x; drop table y')).toThrow();
    expect(() => createMemoryItemsTableSQL('dolfinhos', 0)).toThrow();
  });
});

describe.skipIf(!url)('memória de processos no Postgres (real)', () => {
  const pool = new pg.Pool({ connectionString: url });
  const schema = `dolfinhos_mem_${Date.now()}`;
  const store = createPostgresMemoryItemStore({ client: pool, schema });
  beforeAll(() => store.migrate());
  afterAll(async () => {
    await pool.query(`drop schema if exists ${schema} cascade`);
    await pool.end();
  });

  it('busca sem acento, só ativas e dentro da validade; consolida duplicadas; separa empresas', async () => {
    const first = await store.save(item());
    const twin = await store.save(item({ text: 'Conferir a nota fiscal. Abrir chamado no financeiro. Avisar o cliente.', status: 'proposed' }));
    expect(twin).toMatchObject({ id: first.id, status: 'active' });
    await store.save(item({ title: 'Reembolso vencido', text: 'Reembolso por planilha', expiresAt: '2020-01-01T00:00:00.000Z' }));
    await store.save(item({ tenantId: 't2', text: 'Reembolso da outra empresa' }));
    await store.save(item({ kind: 'restriction', title: 'Boleto', text: 'Nunca enviar boleto por WhatsApp', deny: { capability: 'whatsapp_enviar' } }));

    expect((await store.search({ tenantId: 't1', query: 'reembolsos e notas', scopes: [TENANT_SCOPE] })).map((h) => h.title)).toEqual(['Reembolso']);
    expect(await store.list({ tenantId: 't1', includeExpired: true })).toHaveLength(3);
    expect(await store.list({ tenantId: 't1', kind: 'restriction' })).toMatchObject([{ deny: { capability: 'whatsapp_enviar' } }]);
    expect(restrictionRules(await store.list({ tenantId: 't1' }))).toHaveLength(1);
    expect(await store.search({ tenantId: 't1', query: 'reembolso', audience: 'all' })).toEqual([]);

    await expect(store.save({ ...item({ tenantId: 't2' }), id: first.id })).rejects.toThrow(/não existe/);
    const edited = await store.save({ ...first, text: 'Novo passo a passo do reembolso', reviewedBy: 'Ana' });
    expect(edited).toMatchObject({ id: first.id, text: 'Novo passo a passo do reembolso', reviewedBy: 'Ana', createdAt: first.createdAt });
    await store.remove('t1', first.id);
    expect(await store.get('t1', first.id)).toBeNull();
  });
});
