import { MAX_TASK_NOTES, TaskConflictError, type BoardTask, type TaskStore } from '@dolfinhos/core';
import type { PostgresGovernanceOptions } from './governance.js';

const IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const json = (value: unknown) => (typeof value === 'string' ? JSON.parse(value) : value);
const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : null);

/** SQL da tabela do quadro de tarefas. */
export function createTasksTableSQL(schema = 'dolfinhos') {
  if (!IDENTIFIER.test(schema)) throw new Error(`Nome de schema inválido: "${schema}".`);
  return `
create schema if not exists ${schema};
create table if not exists ${schema}.tasks (
  id text primary key,
  tenant_id text,
  title text not null,
  description text,
  status text not null,
  assignee jsonb,
  parent_id text,
  due_at timestamptz,
  next_check_at timestamptz,
  checkpoint text,
  notes jsonb not null default '[]'::jsonb,
  runs integer not null default 0,
  locked_until timestamptz,
  created_by jsonb,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists tasks_tenant_idx on ${schema}.tasks (tenant_id, created_at desc);
create index if not exists tasks_parent_idx on ${schema}.tasks (parent_id) where parent_id is not null;
create index if not exists tasks_due_idx on ${schema}.tasks (coalesce(next_check_at, created_at))
  where (assignee->>'type') = 'operator' and status in ('open', 'doing');
`.trim();
}

const fromRow = (r: Record<string, any>): BoardTask => ({
  id: r.id,
  tenantId: r.tenant_id,
  title: r.title,
  ...(r.description ? { description: r.description } : {}),
  status: r.status,
  assignee: json(r.assignee) ?? null,
  parentId: r.parent_id,
  dueAt: iso(r.due_at),
  nextCheckAt: iso(r.next_check_at),
  ...(r.checkpoint ? { checkpoint: r.checkpoint } : {}),
  notes: json(r.notes) ?? [],
  runs: Number(r.runs),
  lockedUntil: iso(r.locked_until),
  createdBy: json(r.created_by) ?? null,
  createdAt: iso(r.created_at)!,
  updatedAt: iso(r.updated_at)!,
  version: Number(r.version),
});

const COLUMNS: Record<string, [column: string, cast?: string]> = {
  title: ['title'],
  description: ['description'],
  status: ['status'],
  assignee: ['assignee', 'jsonb'],
  dueAt: ['due_at', 'timestamptz'],
  nextCheckAt: ['next_check_at', 'timestamptz'],
  checkpoint: ['checkpoint'],
  lockedUntil: ['locked_until', 'timestamptz'],
  runs: ['runs', 'integer'],
};

/** Quadro de tarefas no Postgres; vários workers pegam tarefas com `for update skip locked`. */
export function createPostgresTaskStore(options: PostgresGovernanceOptions): TaskStore & { migrate(): Promise<void> } {
  const schema = options.schema ?? 'dolfinhos';
  if (!IDENTIFIER.test(schema)) throw new Error(`Nome de schema inválido: "${schema}".`);
  const { client } = options;
  const t = `${schema}.tasks`;
  return {
    async migrate() {
      await client.query(createTasksTableSQL(schema));
    },

    async list({ tenantId, status, assignee, parentId, limit = 200 }) {
      const statuses = status === undefined ? null : Array.isArray(status) ? status : [status];
      const { rows } = await client.query(
        `select * from ${t}
          where tenant_id is not distinct from $1
            and ($2::text[] is null or status = any($2))
            and ($3::text is null or (assignee->>'type' = $3 and assignee->>'id' = $4))
            and (not $5::boolean or parent_id is not distinct from $6)
          order by created_at desc limit $7`,
        [tenantId, statuses, assignee?.type ?? null, assignee?.id ?? null, parentId !== undefined, parentId ?? null, Math.min(Math.max(limit, 1), 1000)],
      );
      return rows.map(fromRow);
    },

    async get(tenantId, id) {
      const { rows } = await client.query(`select * from ${t} where tenant_id is not distinct from $1 and id = $2`, [tenantId, id]);
      return rows[0] ? fromRow(rows[0]) : null;
    },

    async create(input) {
      const { rows } = await client.query(
        `insert into ${t} (id, tenant_id, title, description, status, assignee, parent_id, due_at, next_check_at, checkpoint, created_by)
         values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11::jsonb) returning *`,
        [
          crypto.randomUUID(),
          input.tenantId,
          input.title,
          input.description ?? null,
          input.status ?? 'open',
          input.assignee ? JSON.stringify(input.assignee) : null,
          input.parentId ?? null,
          input.dueAt ?? null,
          input.nextCheckAt ?? null,
          input.checkpoint ?? null,
          input.createdBy ? JSON.stringify(input.createdBy) : null,
        ],
      );
      return fromRow(rows[0]);
    },

    async update(tenantId, id, { note, ...patch }, version) {
      const sets: string[] = [];
      const values: unknown[] = [tenantId, id, version ?? null];
      for (const [key, value] of Object.entries(patch)) {
        const column = COLUMNS[key];
        if (!column || value === undefined) continue;
        values.push(column[1] === 'jsonb' && value !== null ? JSON.stringify(value) : value);
        sets.push(`${column[0]} = $${values.length}${column[1] ? `::${column[1]}` : ''}`);
      }
      if (note) {
        values.push(JSON.stringify([{ ...note, text: note.text.slice(0, 2000), at: new Date().toISOString() }]));
        // Junta o relato e guarda só os últimos MAX_TASK_NOTES.
        sets.push(
          `notes = (select coalesce(jsonb_agg(n order by i), '[]'::jsonb) from jsonb_array_elements(notes || $${values.length}::jsonb) with ordinality as x(n, i)
                     where i > jsonb_array_length(notes || $${values.length}::jsonb) - ${MAX_TASK_NOTES})`,
        );
      }
      const { rows } = await client.query(
        `update ${t} set ${[...sets, 'version = version + 1', 'updated_at = now()'].join(', ')}
          where tenant_id is not distinct from $1 and id = $2 and ($3::integer is null or version = $3) returning *`,
        values,
      );
      if (rows[0]) return fromRow(rows[0]);
      if (version !== undefined && (await this.get(tenantId, id))) throw new TaskConflictError();
      throw new Error('Esta tarefa não existe.');
    },

    async claim({ limit = 5, leaseMs = 15 * 60_000 }) {
      const { rows } = await client.query(
        `update ${t} k set status = 'doing', runs = k.runs + 1, locked_until = now() + ($1 || ' milliseconds')::interval, version = k.version + 1, updated_at = now()
          where k.id in (
            select id from ${t}
             where (assignee->>'type') = 'operator'
               and ((status = 'open' and (next_check_at is null or next_check_at <= now())) or (status = 'doing' and locked_until <= now()))
             order by coalesce(next_check_at, created_at) limit $2 for update skip locked)
          returning k.*`,
        [String(Math.trunc(leaseMs)), Math.min(Math.max(limit, 1), 100)],
      );
      return rows.map(fromRow);
    },
  };
}
