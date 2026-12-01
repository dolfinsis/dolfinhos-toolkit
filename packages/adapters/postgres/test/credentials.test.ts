import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresCredentialStore } from '../src/index.js';

const url = process.env.DOLFINHOS_TEST_DATABASE_URL;
const SECRET = 'segredo-de-teste-com-mais-de-32-caracteres!!';

describe('createPostgresCredentialStore', () => {
  it('recusa segredo curto', () => {
    expect(() => createPostgresCredentialStore({ client: { query: async () => ({ rows: [], rowCount: 0 }) }, encryptionKey: 'curto' })).toThrow(/32 caracteres/);
  });
});

describe.skipIf(!url)('chaves por empresa no Postgres (real)', () => {
  const pool = new pg.Pool({ connectionString: url });
  const schema = `dolfinhos_cred_${Date.now()}`;
  const store = createPostgresCredentialStore({ client: pool, schema, encryptionKey: SECRET });
  beforeAll(() => store.migrate());
  afterAll(async () => {
    await pool.query(`drop schema if exists ${schema} cascade`);
    await pool.end();
  });

  it('guarda criptografado, devolve só para o servidor e lista só o final', async () => {
    const info = await store.set('t1', 'deepseek', 'sk-chave-da-empresa-1-a3f9', 'ana');
    expect(info).toMatchObject({ name: 'deepseek', last4: 'a3f9', updatedBy: 'ana' });
    expect(await store.get('t1', 'deepseek')).toBe('sk-chave-da-empresa-1-a3f9');
    expect(await store.get('t2', 'deepseek')).toBeNull();
    expect(await store.list('t1')).toEqual([expect.objectContaining({ name: 'deepseek', last4: 'a3f9' })]);
    expect(JSON.stringify(await store.list('t1'))).not.toContain('sk-chave');

    // No banco não há a chave em claro.
    const { rows } = await pool.query(`select secret from ${schema}.credentials`);
    expect(rows[0].secret).toMatch(/^v1:/);
    expect(rows[0].secret).not.toContain('sk-chave');

    // Copiar o texto cifrado para outra empresa não funciona.
    await store.set('t2', 'deepseek', 'sk-outra-empresa-0000');
    await pool.query(`update ${schema}.credentials set secret = $1 where tenant_key = 't2'`, [rows[0].secret]);
    await expect(store.get('t2', 'deepseek')).rejects.toThrow(/Cadastre a chave de novo/);

    // Outro segredo do servidor não lê as chaves.
    const other = createPostgresCredentialStore({ client: pool, schema, encryptionKey: 'outro-segredo-tambem-com-mais-de-32-caracteres' });
    await expect(other.get('t1', 'deepseek')).rejects.toThrow(/segredo do servidor mudou/);

    // Trocar o segredo sem perder as chaves: o antigo vai em previousEncryptionKeys e a chave é regravada.
    const rotated = createPostgresCredentialStore({ client: pool, schema, encryptionKey: 'segredo-novo-tambem-com-mais-de-32-caracteres', previousEncryptionKeys: [SECRET] });
    expect(await rotated.get('t1', 'deepseek')).toBe('sk-chave-da-empresa-1-a3f9');
    const onlyNew = createPostgresCredentialStore({ client: pool, schema, encryptionKey: 'segredo-novo-tambem-com-mais-de-32-caracteres' });
    expect(await onlyNew.get('t1', 'deepseek')).toBe('sk-chave-da-empresa-1-a3f9');
    await expect(store.get('t1', 'deepseek')).rejects.toThrow(/segredo do servidor mudou/);
    // Texto cifrado cortado (tag curta) não é aceito.
    const { rows: now } = await pool.query(`select secret from ${schema}.credentials where tenant_key = 't1'`);
    await pool.query(`update ${schema}.credentials set secret = $1 where tenant_key = 't1'`, [now[0].secret.slice(0, 30)]);
    await expect(onlyNew.get('t1', 'deepseek')).rejects.toThrow(/Cadastre a chave de novo/);

    await store.set('t1', 'deepseek', 'sk-chave-nova-b7c1', 'bia');
    expect(await store.get('t1', 'deepseek')).toBe('sk-chave-nova-b7c1');
    await store.remove('t1', 'deepseek');
    expect(await store.get('t1', 'deepseek')).toBeNull();
  });
});
