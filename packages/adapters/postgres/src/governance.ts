import { auditLimit, type AuditRecord, type AuditStore, type SettingsStore, type TenantSettings } from '@dolfinhos/core';
import type { PgQueryable } from './index.js';

export interface PostgresGovernanceOptions {
  client: PgQueryable;
  /** Schema das tabelas `settings` e `audit`. Padrão: `dolfinhos`. */
  schema?: string;
}

const IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function assertSchema(schema: string) {
  if (!IDENTIFIER.test(schema)) throw new Error(`Nome de schema inválido: "${schema}".`);
}

/** SQL das tabelas de configurações e auditoria, para rodar na ferramenta de migração. */
export function createGovernanceTablesSQL(schema = 'dolfinhos') {
  assertSchema(schema);
  return `
create schema if not exists ${schema};
create table if not exists ${schema}.settings (
  tenant_id text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
create table if not exists ${schema}.audit (
  id text primary key,
  tenant_id text,
  at timestamptz not null,
  actor jsonb,
  channel text,
  session_id text not null,
  run_id text not null,
  agent_id text not null,
  tool_call_id text not null,
  capability text not null,
  kind text not null,
  risk text not null,
  input jsonb,
  decision text not null,
  rule text,
  status text not null,
  error text
);
alter table ${schema}.audit add column if not exists decided_by jsonb;
alter table ${schema}.audit add column if not exists operator_id text;
create index if not exists audit_tenant_at_idx on ${schema}.audit (tenant_id, at desc);
`.trim();
}

const json = (value: unknown) => (typeof value === 'string' ? JSON.parse(value) : value);

export function createPostgresSettingsStore(options: PostgresGovernanceOptions): SettingsStore & { migrate(): Promise<void> } {
  const schema = options.schema ?? 'dolfinhos';
  assertSchema(schema);
  const { client } = options;
  const fromRow = (row: Record<string, any>): TenantSettings => ({ ...json(row.data), updatedAt: new Date(row.updated_at).toISOString() });
  return {
    async migrate() {
      await client.query(createGovernanceTablesSQL(schema));
    },
    async get(tenantId) {
      const { rows } = await client.query(`select data, updated_at from ${schema}.settings where tenant_id = $1`, [tenantId]);
      return rows[0] ? fromRow(rows[0]) : null;
    },
    async set(tenantId, settings) {
      const { updatedAt: _ignored, ...data } = settings;
      const { rows } = await client.query(
        `insert into ${schema}.settings (tenant_id, data, updated_at) values ($1, $2::jsonb, now())
         on conflict (tenant_id) do update set data = excluded.data, updated_at = now()
         returning data, updated_at`,
        [tenantId, JSON.stringify(data)],
      );
      return fromRow(rows[0]);
    },
    /** Muda só as chaves dadas num comando (`null` remove): duas telas salvando juntas não se apagam. */
    async patch(tenantId, changes) {
      const set = Object.fromEntries(Object.entries(changes).filter(([key, value]) => value !== null && key !== 'updatedAt'));
      const remove = Object.entries(changes).filter(([, value]) => value === null).map(([key]) => key);
      const { rows } = await client.query(
        `insert into ${schema}.settings (tenant_id, data, updated_at) values ($1, jsonb_build_object('rules', '[]'::jsonb) || $2::jsonb - $3::text[], now())
         on conflict (tenant_id) do update set data = (${schema}.settings.data || $2::jsonb) - $3::text[], updated_at = now()
         returning data, updated_at`,
        [tenantId, JSON.stringify(set), remove],
      );
      return fromRow(rows[0]);
    },
  };
}

export function createPostgresAuditStore(options: PostgresGovernanceOptions): AuditStore & { migrate(): Promise<void> } {
  const schema = options.schema ?? 'dolfinhos';
  assertSchema(schema);
  const { client } = options;
  return {
    async migrate() {
      await client.query(createGovernanceTablesSQL(schema));
    },
    async append(r) {
      await client.query(
        `insert into ${schema}.audit (id, tenant_id, at, actor, channel, session_id, run_id, agent_id, tool_call_id, capability, kind, risk, input, decision, rule, status, error, decided_by, operator_id)
         values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, $15, $16, $17, $18::jsonb, $19)`,
        [
          r.id,
          r.tenantId,
          r.at,
          r.actor ? JSON.stringify(r.actor) : null,
          r.channel,
          r.sessionId,
          r.runId,
          r.agentId,
          r.toolCallId,
          r.capability,
          r.kind,
          r.risk,
          JSON.stringify(r.input ?? null),
          r.decision,
          r.rule ?? null,
          r.status,
          r.error ?? null,
          r.decidedBy ? JSON.stringify(r.decidedBy) : null,
          r.operatorId ?? null,
        ],
      );
    },
    async list(q) {
      const values: unknown[] = [];
      const where: string[] = [];
      const add = (column: string, op: string, value: unknown) => {
        values.push(value);
        where.push(`${column} ${op} $${values.length}`);
      };
      if (q.tenantId === null) where.push('tenant_id is null');
      else add('tenant_id', '=', q.tenantId);
      if (q.sessionId) add('session_id', '=', q.sessionId);
      if (q.capability) add('capability', '=', q.capability);
      if (q.before) add('at', '<', q.before);
      values.push(auditLimit(q.limit));
      const { rows } = await client.query(`select * from ${schema}.audit where ${where.join(' and ')} order by at desc limit $${values.length}`, values);
      return rows.map(
        (row): AuditRecord => ({
          id: row.id,
          tenantId: row.tenant_id,
          at: new Date(row.at).toISOString(),
          actor: json(row.actor),
          channel: row.channel,
          sessionId: row.session_id,
          runId: row.run_id,
          agentId: row.agent_id,
          toolCallId: row.tool_call_id,
          capability: row.capability,
          kind: row.kind,
          risk: row.risk,
          input: json(row.input),
          decision: row.decision,
          ...(row.rule ? { rule: row.rule } : {}),
          status: row.status,
          ...(row.error ? { error: row.error } : {}),
          ...(row.decided_by ? { decidedBy: json(row.decided_by) } : {}),
          ...(row.operator_id ? { operatorId: row.operator_id } : {}),
        }),
      );
    },
    async activity(q) {
      const values: unknown[] = [q.from, q.to];
      const tenant = q.tenantId === null ? 'tenant_id is null' : `tenant_id = $${values.push(q.tenantId)}`;
      const { rows } = await client.query(
        `select operator_id, count(*) actions,
           count(*) filter (where decision = 'auto') auto, count(*) filter (where decision = 'approved') approved,
           count(*) filter (where decision = 'rejected') rejected, count(*) filter (where decision = 'denied') denied,
           count(*) filter (where status = 'error') errors
         from ${schema}.audit where ${tenant} and at >= $1 and at < $2 and operator_id is not null
         group by operator_id order by actions desc`,
        values,
      );
      return rows.map((r) => ({
        operatorId: r.operator_id,
        actions: Number(r.actions),
        auto: Number(r.auto),
        approved: Number(r.approved),
        rejected: Number(r.rejected),
        denied: Number(r.denied),
        errors: Number(r.errors),
      }));
    },
  };
}
