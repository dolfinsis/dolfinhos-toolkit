import type { CatalogState, CatalogStore } from '@dolfinhos/core';
import type { PostgresGovernanceOptions } from './governance.js';

const IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/** SQL da tabela com a última foto das capacidades e o histórico de mudanças (uma linha só). */
export function createCatalogTableSQL(schema = 'dolfinhos') {
  if (!IDENTIFIER.test(schema)) throw new Error(`Nome de schema inválido: "${schema}".`);
  return `
create schema if not exists ${schema};
create table if not exists ${schema}.catalog (
  id text primary key default 'app',
  state jsonb not null,
  updated_at timestamptz not null default now()
);
`.trim();
}

/** Foto das capacidades no Postgres, compartilhada entre as instâncias. */
export function createPostgresCatalogStore(options: PostgresGovernanceOptions): CatalogStore & { migrate(): Promise<void> } {
  const schema = options.schema ?? 'dolfinhos';
  if (!IDENTIFIER.test(schema)) throw new Error(`Nome de schema inválido: "${schema}".`);
  const { client } = options;
  return {
    async migrate() {
      await client.query(createCatalogTableSQL(schema));
    },
    async get() {
      const { rows } = await client.query(`select state from ${schema}.catalog where id = 'app'`);
      const state = rows[0]?.state;
      return state ? ((typeof state === 'string' ? JSON.parse(state) : state) as CatalogState) : null;
    },
    async set(state) {
      await client.query(
        `insert into ${schema}.catalog (id, state, updated_at) values ('app', $1::jsonb, now())
         on conflict (id) do update set state = excluded.state, updated_at = now()`,
        [JSON.stringify(state)],
      );
    },
  };
}
