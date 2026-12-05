import { OperatorConflictError, type Operator, type OperatorStore } from '@dolfinhos/core';
import type { PostgresGovernanceOptions } from './governance.js';

const IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const schemaOf = (schema = 'dolfinhos') => {
  if (!IDENTIFIER.test(schema)) throw new Error(`Nome de schema inválido: "${schema}".`);
  return schema;
};
/** Chave da empresa nas tabelas (tenant nulo vira ''), para poder fazer parte da chave primária. */
const tenantKey = (tenantId: string | null) => tenantId ?? '';
const json = (value: unknown) => (typeof value === 'string' ? JSON.parse(value) : value);

/** SQL da tabela de operadores, para rodar na ferramenta de migração. */
export function createOperatorsTableSQL(schema = 'dolfinhos') {
  schemaOf(schema);
  return `
create schema if not exists ${schema};
create table if not exists ${schema}.operators (
  tenant_key text not null,
  id text not null,
  tenant_id text,
  status text not null,
  data jsonb not null,
  version integer not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_key, id)
);
`.trim();
}

const fromRow = (row: Record<string, any>): Operator => ({
  ...json(row.data),
  id: row.id,
  tenantId: row.tenant_id,
  status: row.status,
  version: row.version,
  createdAt: new Date(row.created_at).toISOString(),
  updatedAt: new Date(row.updated_at).toISOString(),
});

export function createPostgresOperatorStore(options: PostgresGovernanceOptions): OperatorStore & { migrate(): Promise<void> } {
  const schema = schemaOf(options.schema);
  const { client } = options;
  return {
    async migrate() {
      await client.query(createOperatorsTableSQL(schema));
    },

    async list(tenantId) {
      const { rows } = await client.query(`select * from ${schema}.operators where tenant_key = $1 order by created_at, id limit 500`, [tenantKey(tenantId)]);
      return rows.map(fromRow);
    },

    async get(tenantId, id) {
      const { rows } = await client.query(`select * from ${schema}.operators where tenant_key = $1 and id = $2`, [tenantKey(tenantId), id]);
      return rows[0] ? fromRow(rows[0]) : null;
    },

    async save(operator, expectedVersion) {
      const { id, tenantId, status, ...data } = operator;
      const values = [tenantKey(tenantId), id, tenantId, status, JSON.stringify(data)];
      // Criar só cria; editar só passa se ninguém gravou depois da versão lida.
      const { rows } =
        expectedVersion === undefined
          ? await client.query(
              `insert into ${schema}.operators (tenant_key, id, tenant_id, status, data, version)
               values ($1, $2, $3, $4, $5::jsonb, 1)
               on conflict (tenant_key, id) do nothing
               returning *`,
              values,
            )
          : await client.query(
              // Sem o tenant_id ($3 do insert): o Postgres recusa parâmetro que a consulta não usa.
              `update ${schema}.operators set status = $3, data = $4::jsonb, version = version + 1, updated_at = now()
               where tenant_key = $1 and id = $2 and version = $5
               returning *`,
              [values[0], id, status, values[4], expectedVersion],
            );
      if (!rows[0]) throw new OperatorConflictError(id);
      return fromRow(rows[0]);
    },
  };
}
