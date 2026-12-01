import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { last4, type CredentialInfo, type CredentialStore } from '@dolfinhos/core';
import type { PgQueryable } from './index.js';

export interface PostgresCredentialOptions {
  client: PgQueryable;
  /** Schema da tabela `credentials`. Padrão: `dolfinhos`. */
  schema?: string;
  /**
   * Segredo do servidor que criptografa as chaves (no mínimo 32 caracteres,
   * ex.: `openssl rand -base64 32`). Fica no ambiente, nunca no banco: quem
   * tiver só o banco não lê as chaves. Trocar o segredo invalida as chaves
   * salvas (as empresas cadastram de novo).
   */
  encryptionKey: string;
  /**
   * Segredos anteriores, para trocar o `encryptionKey` sem perder as chaves
   * salvas: o que só abre com um antigo é regravado com o atual na leitura.
   */
  previousEncryptionKeys?: string[];
}

const IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const VERSION = 'v1';

export function createCredentialsTableSQL(schema = 'dolfinhos') {
  if (!IDENTIFIER.test(schema)) throw new Error(`Nome de schema inválido: "${schema}".`);
  return `
create schema if not exists ${schema};
create table if not exists ${schema}.credentials (
  tenant_key text not null,
  name text not null,
  tenant_id text,
  secret text not null,
  last4 text not null,
  updated_at timestamptz not null default now(),
  updated_by text,
  primary key (tenant_key, name)
);
`.trim();
}

/**
 * Chaves de API por empresa no Postgres, criptografadas com AES-256-GCM. Cada
 * valor fica preso à sua empresa e ao seu provedor (dados associados): copiar
 * o texto cifrado para outra linha faz a leitura falhar.
 */
export function createPostgresCredentialStore(options: PostgresCredentialOptions): CredentialStore & { migrate(): Promise<void> } {
  const schema = options.schema ?? 'dolfinhos';
  if (!IDENTIFIER.test(schema)) throw new Error(`Nome de schema inválido: "${schema}".`);
  for (const secret of [options.encryptionKey, ...(options.previousEncryptionKeys ?? [])]) {
    if (!secret || secret.length < 32) throw new Error('Dolfinhos: `encryptionKey` precisa de pelo menos 32 caracteres (ex.: openssl rand -base64 32).');
  }
  const derive = (secret: string) => Buffer.from(hkdfSync('sha256', secret, 'dolfinhos', 'credentials-v1', 32));
  const key = derive(options.encryptionKey);
  const previous = (options.previousEncryptionKeys ?? []).map(derive);
  const { client } = options;
  const tenantKey = (tenantId: string | null) => tenantId ?? '';
  const aad = (tenantId: string | null, name: string) => Buffer.from(`${tenantKey(tenantId)}\u0000${name}`);

  const encrypt = (value: string, tenantId: string | null, name: string) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(aad(tenantId, name));
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return `${VERSION}:${Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')}`;
  };

  const decryptWith = (secretKey: Buffer, raw: Buffer, tenantId: string | null, name: string) => {
    const decipher = createDecipheriv('aes-256-gcm', secretKey, raw.subarray(0, 12), { authTagLength: 16 });
    decipher.setAAD(aad(tenantId, name));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  };

  /** Abre com o segredo atual ou com um anterior (`rotated` diz se precisa regravar). */
  const decrypt = (stored: string, tenantId: string | null, name: string) => {
    const [version, payload] = stored.split(':');
    if (version !== VERSION || !payload) throw new Error('Dolfinhos: formato de chave salva desconhecido.');
    const raw = Buffer.from(payload, 'base64');
    if (raw.length < 29) throw new Error('Dolfinhos: chave salva incompleta.');
    for (const [index, candidate] of [key, ...previous].entries()) {
      try {
        return { value: decryptWith(candidate, raw, tenantId, name), rotated: index > 0 };
      } catch {
        // tenta o próximo segredo
      }
    }
    throw new Error('Dolfinhos: nenhum segredo abre esta chave.');
  };

  const info = (row: Record<string, any>): CredentialInfo => ({
    name: row.name,
    last4: row.last4,
    updatedAt: new Date(row.updated_at).toISOString(),
    ...(row.updated_by ? { updatedBy: row.updated_by } : {}),
  });

  return {
    async migrate() {
      await client.query(createCredentialsTableSQL(schema));
    },

    async get(tenantId, name) {
      const { rows } = await client.query(`select secret from ${schema}.credentials where tenant_key = $1 and name = $2`, [tenantKey(tenantId), name]);
      if (!rows[0]) return null;
      let opened: { value: string; rotated: boolean };
      try {
        opened = decrypt(rows[0].secret, tenantId, name);
      } catch {
        // Segredo do servidor trocado ou valor adulterado: falha fechado, sem detalhes.
        throw new Error('Dolfinhos: não foi possível ler a chave salva desta empresa (o segredo do servidor mudou?). Cadastre a chave de novo.');
      }
      if (opened.rotated) {
        // Regrava com o segredo atual, só se ninguém trocou a chave nesse meio-tempo.
        await client.query(`update ${schema}.credentials set secret = $3 where tenant_key = $1 and name = $2 and secret = $4`, [
          tenantKey(tenantId),
          name,
          encrypt(opened.value, tenantId, name),
          rows[0].secret,
        ]);
      }
      return opened.value;
    },

    async set(tenantId, name, value, updatedBy) {
      const { rows } = await client.query(
        `insert into ${schema}.credentials (tenant_key, name, tenant_id, secret, last4, updated_at, updated_by)
         values ($1, $2, $3, $4, $5, now(), $6)
         on conflict (tenant_key, name) do update set secret = excluded.secret, last4 = excluded.last4, updated_at = now(), updated_by = excluded.updated_by
         returning name, last4, updated_at, updated_by`,
        [tenantKey(tenantId), name, tenantId, encrypt(value, tenantId, name), last4(value), updatedBy ?? null],
      );
      return info(rows[0]);
    },

    async remove(tenantId, name) {
      await client.query(`delete from ${schema}.credentials where tenant_key = $1 and name = $2`, [tenantKey(tenantId), name]);
    },

    async list(tenantId) {
      const { rows } = await client.query(`select name, last4, updated_at, updated_by from ${schema}.credentials where tenant_key = $1 order by name`, [tenantKey(tenantId)]);
      return rows.map(info);
    },
  };
}
