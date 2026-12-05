import { DEFAULT_LEASE_MS, type Job, type JobQueue } from '@dolfinhos/core';
import type { PostgresGovernanceOptions } from './governance.js';

const IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const json = (value: unknown) => (typeof value === 'string' ? JSON.parse(value) : value);
const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : null);

/** SQL da tabela da fila. */
export function createJobsTableSQL(schema = 'dolfinhos') {
  if (!IDENTIFIER.test(schema)) throw new Error(`Nome de schema inválido: "${schema}".`);
  return `
create schema if not exists ${schema};
create table if not exists ${schema}.jobs (
  id text primary key,
  type text not null,
  tenant_id text,
  payload jsonb not null,
  key text unique,
  status text not null,
  run_at timestamptz not null,
  attempts integer not null default 0,
  max_attempts integer not null,
  last_error text,
  locked_by text,
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists jobs_due_idx on ${schema}.jobs (run_at) where status in ('queued', 'running');
create index if not exists jobs_tenant_idx on ${schema}.jobs (tenant_id, created_at desc);
`.trim();
}

const fromRow = (r: Record<string, any>): Job => ({
  id: r.id,
  type: r.type,
  tenantId: r.tenant_id,
  payload: json(r.payload),
  key: r.key,
  status: r.status,
  runAt: iso(r.run_at)!,
  attempts: Number(r.attempts),
  maxAttempts: Number(r.max_attempts),
  ...(r.last_error ? { lastError: r.last_error } : {}),
  lockedBy: r.locked_by,
  lockedUntil: iso(r.locked_until),
  createdAt: iso(r.created_at)!,
  updatedAt: iso(r.updated_at)!,
});

/**
 * Fila no Postgres, sem Redis nem extensão: vários processos pegam trabalhos
 * ao mesmo tempo com `for update skip locked`, sem pegar o mesmo duas vezes.
 */
export function createPostgresJobQueue(options: PostgresGovernanceOptions): JobQueue & { migrate(): Promise<void> } {
  const schema = options.schema ?? 'dolfinhos';
  if (!IDENTIFIER.test(schema)) throw new Error(`Nome de schema inválido: "${schema}".`);
  const { client } = options;
  const t = `${schema}.jobs`;
  return {
    async migrate() {
      await client.query(createJobsTableSQL(schema));
    },

    async enqueue(input) {
      const { rows } = await client.query(
        `insert into ${t} (id, type, tenant_id, payload, key, status, run_at, max_attempts)
         values ($1, $2, $3, $4::jsonb, $5, 'queued', $6, $7)
         on conflict (key) do nothing returning *`,
        [crypto.randomUUID(), input.type, input.tenantId, JSON.stringify(input.payload), input.key ?? null, input.runAt ?? new Date(), input.maxAttempts ?? 5],
      );
      if (rows[0]) return { job: fromRow(rows[0]), created: true };
      const existing = await client.query(`select * from ${t} where key = $1`, [input.key]);
      return { job: fromRow(existing.rows[0]), created: false };
    },

    async claim({ worker, limit = 10, leaseMs = DEFAULT_LEASE_MS }) {
      // Trabalho que derrubou o processo em todas as tentativas não volta mais.
      await client.query(
        `update ${t} set status = 'failed', last_error = 'O processo parou durante a execução em todas as tentativas.', locked_by = null, locked_until = null, updated_at = now()
          where status = 'running' and locked_until <= now() and attempts >= max_attempts`,
      );
      const { rows } = await client.query(
        `update ${t} j set status = 'running', attempts = j.attempts + 1, locked_by = $1, locked_until = now() + ($2 || ' milliseconds')::interval, updated_at = now()
          where j.id in (
            select id from ${t}
             where (status = 'queued' and run_at <= now()) or (status = 'running' and locked_until <= now())
             order by run_at limit $3 for update skip locked)
          returning j.*`,
        [worker, String(Math.trunc(leaseMs)), Math.min(Math.max(limit, 1), 100)],
      );
      return rows.map(fromRow).sort((a, b) => a.runAt.localeCompare(b.runAt));
    },

    async complete(id) {
      await client.query(`update ${t} set status = 'done', locked_by = null, locked_until = null, updated_at = now() where id = $1`, [id]);
    },

    async fail(id, error, retryAt) {
      await client.query(
        `update ${t} set status = case when $3::timestamptz is null then 'failed' else 'queued' end, run_at = coalesce($3::timestamptz, run_at),
           last_error = $2, locked_by = null, locked_until = null, updated_at = now() where id = $1`,
        [id, error.slice(0, 1000), retryAt],
      );
    },

    async list({ tenantId, status, type, limit = 100 }) {
      const { rows } = await client.query(
        `select * from ${t} where ($1::boolean or tenant_id is not distinct from $2) and ($3::text is null or status = $3) and ($4::text is null or type = $4)
          order by created_at desc limit $5`,
        [tenantId === undefined, tenantId ?? null, status ?? null, type ?? null, Math.min(Math.max(limit, 1), 1000)],
      );
      return rows.map(fromRow);
    },

    async prune(before) {
      const { rowCount } = await client.query(`delete from ${t} where status in ('done', 'failed') and updated_at < $1`, [before]);
      return rowCount ?? 0;
    },
  };
}
