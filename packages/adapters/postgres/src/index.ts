import { SessionConflictError, type MemoryAdapter, type SessionState } from '@dolfinhos/core';

export { createGovernanceTablesSQL, createPostgresAuditStore, createPostgresSettingsStore } from './governance.js';
export type { PostgresGovernanceOptions } from './governance.js';
export { createPostgresUsageStore, createUsageTableSQL } from './usage.js';
export { createKnowledgeTablesSQL, createPostgresFactStore, createPostgresKnowledgeStore } from './knowledge.js';
export { createCredentialsTableSQL, createPostgresCredentialStore } from './credentials.js';
export { createOperatorsTableSQL, createPostgresOperatorStore } from './operators.js';
export { createMemoryItemsTableSQL, createPostgresMemoryItemStore } from './memory-items.js';
export type { PostgresMemoryItemOptions } from './memory-items.js';
export { createJobsTableSQL, createPostgresJobQueue } from './queue.js';
export { createPostgresTaskStore, createTasksTableSQL } from './board.js';
export { createPostgresEventBus } from './bus.js';
export { createPostgresReportStore, createReportsTableSQL } from './reports.js';
export { createCatalogTableSQL, createPostgresCatalogStore } from './catalog.js';
export type { PostgresEventBusOptions } from './bus.js';
export type { PostgresCredentialOptions } from './credentials.js';

/**
 * Qualquer cliente com `query(text, values)` no formato do `pg`: `Pool`,
 * `Client`, ou o Postgres do Supabase/Neon via `pg`.
 */
export interface PgQueryable {
  query(text: string, values?: unknown[]): Promise<{ rows: any[]; rowCount: number | null }>;
}

export interface PostgresAdapterOptions {
  client: PgQueryable;
  /** Nome da tabela (pode incluir schema). Padrão: `dolfinhos_sessions`. */
  table?: string;
}

export interface PostgresMemoryAdapter extends MemoryAdapter {
  /** Cria a tabela e o índice, se não existirem. */
  migrate(): Promise<void>;
}

const IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)?$/;

/** SQL da tabela, para quem prefere rodar na própria ferramenta de migração. */
export function createSessionsTableSQL(table = 'dolfinhos_sessions') {
  assertIdentifier(table);
  const index = `${table.replace('.', '_')}_owner_idx`;
  const pendingIndex = `${table.replace('.', '_')}_pending_idx`;
  const schema = table.includes('.') ? `create schema if not exists ${table.split('.')[0]};\n` : '';
  return `
${schema}create table if not exists ${table} (
  id text primary key,
  tenant_id text,
  user_id text,
  active_agent_id text not null,
  messages jsonb not null default '[]'::jsonb,
  pending jsonb,
  agents jsonb,
  plan jsonb,
  pod text,
  actor jsonb,
  channel text,
  meta jsonb,
  running_until timestamptz,
  version integer not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table ${table} add column if not exists running_until timestamptz;
alter table ${table} add column if not exists agents jsonb;
alter table ${table} add column if not exists plan jsonb;
alter table ${table} add column if not exists pod text;
alter table ${table} add column if not exists actor jsonb;
alter table ${table} add column if not exists channel text;
alter table ${table} add column if not exists meta jsonb;
create index if not exists ${index.split('.').pop()} on ${table} (tenant_id, user_id, updated_at desc);
create index if not exists ${pendingIndex.split('.').pop()} on ${table} (tenant_id, updated_at desc) where pending is not null;
`.trim();
}

export function createPostgresAdapter(options: PostgresAdapterOptions): PostgresMemoryAdapter {
  const { client } = options;
  const table = options.table ?? 'dolfinhos_sessions';
  assertIdentifier(table);

  return {
    async migrate() {
      await client.query(createSessionsTableSQL(table));
    },

    async load(sessionId) {
      const { rows } = await client.query(`select * from ${table} where id = $1`, [sessionId]);
      return rows[0] ? fromRow(rows[0]) : null;
    },

    async save(state, expectedVersion) {
      const values = [
        state.id,
        state.tenantId,
        state.userId,
        state.activeAgentId,
        JSON.stringify(state.messages),
        state.pending ? JSON.stringify(state.pending) : null,
        state.runningUntil,
        state.agents?.length ? JSON.stringify(state.agents) : null,
        state.plan ? JSON.stringify(state.plan) : null,
        state.pod ?? null,
        state.actor ? JSON.stringify(state.actor) : null,
        state.channel ?? null,
        state.meta ? JSON.stringify(state.meta) : null,
      ];
      const { rows } =
        expectedVersion === 0
          ? await client.query(
              `insert into ${table} (id, tenant_id, user_id, active_agent_id, messages, pending, running_until, agents, plan, pod, actor, channel, meta, version, created_at, updated_at)
               values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8::jsonb, $9::jsonb, $10, $11::jsonb, $12, $13::jsonb, 1, $14, now())
               on conflict (id) do nothing
               returning *`,
              [...values, state.createdAt],
            )
          : await client.query(
              `update ${table}
                  set tenant_id = $2, user_id = $3, active_agent_id = $4, messages = $5::jsonb, pending = $6::jsonb,
                      running_until = $7, agents = $8::jsonb, plan = $9::jsonb, pod = $10, actor = $11::jsonb, channel = $12,
                      meta = $13::jsonb, version = version + 1, updated_at = now()
                where id = $1 and version = $14
                returning *`,
              [...values, expectedVersion],
            );
      if (!rows[0]) throw new SessionConflictError(state.id);
      return fromRow(rows[0]);
    },

    async delete(sessionId) {
      await client.query(`delete from ${table} where id = $1`, [sessionId]);
    },

    async listPending(tenantId, limit) {
      const { rows } = await client.query(
        `select * from ${table} where ${tenantId === null ? 'tenant_id is null' : 'tenant_id = $2'} and pending is not null and actor->>'type' = 'service'
          order by updated_at desc limit $1`,
        tenantId === null ? [limit] : [limit, tenantId],
      );
      return rows.map(fromRow);
    },
  };
}

function fromRow(row: Record<string, any>): SessionState {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    userId: row.user_id,
    activeAgentId: row.active_agent_id,
    messages: typeof row.messages === 'string' ? JSON.parse(row.messages) : row.messages,
    pending: typeof row.pending === 'string' ? JSON.parse(row.pending) : (row.pending ?? null),
    runningUntil: row.running_until ? new Date(row.running_until).toISOString() : null,
    agents: (typeof row.agents === 'string' ? JSON.parse(row.agents) : row.agents) ?? [],
    plan: (typeof row.plan === 'string' ? JSON.parse(row.plan) : row.plan) ?? null,
    ...(row.pod ? { pod: row.pod } : {}),
    ...(row.actor ? { actor: typeof row.actor === 'string' ? JSON.parse(row.actor) : row.actor } : {}),
    ...(row.channel ? { channel: row.channel } : {}),
    ...(row.meta ? { meta: typeof row.meta === 'string' ? JSON.parse(row.meta) : row.meta } : {}),
    version: Number(row.version),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function assertIdentifier(table: string) {
  if (!IDENTIFIER.test(table)) throw new Error(`Nome de tabela inválido: "${table}".`);
}
export { postgresStores } from './stores.js';
