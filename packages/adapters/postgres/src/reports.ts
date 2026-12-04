import { reportLimit, REPORTS_PER_SCHEDULE, type ReportStore, type ScheduledReport } from '@dolfinhos/core';
import type { PostgresGovernanceOptions } from './governance.js';

const IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const json = (value: unknown) => (typeof value === 'string' ? JSON.parse(value) : value);

/** SQL da tabela de relatórios da agenda. */
export function createReportsTableSQL(schema = 'dolfinhos') {
  if (!IDENTIFIER.test(schema)) throw new Error(`Nome de schema inválido: "${schema}".`);
  return `
create schema if not exists ${schema};
create table if not exists ${schema}.reports (
  id text primary key,
  tenant_id text,
  schedule_id text not null,
  title text not null,
  at timestamptz not null,
  status text not null,
  text text not null,
  artifacts jsonb not null default '[]'::jsonb,
  session_id text not null,
  error text
);
create index if not exists reports_tenant_at_idx on ${schema}.reports (tenant_id, at desc);
create index if not exists reports_schedule_at_idx on ${schema}.reports (tenant_id, schedule_id, at desc);
`.trim();
}

const fromRow = (r: Record<string, any>): ScheduledReport => ({
  id: r.id,
  tenantId: r.tenant_id,
  scheduleId: r.schedule_id,
  title: r.title,
  at: new Date(r.at).toISOString(),
  status: r.status,
  text: r.text,
  artifacts: json(r.artifacts) ?? [],
  sessionId: r.session_id,
  ...(r.error ? { error: r.error } : {}),
});

/** Relatórios no Postgres; guarda os `keep` últimos de cada tarefa (padrão: 30). */
export function createPostgresReportStore(options: PostgresGovernanceOptions & { keep?: number }): ReportStore & { migrate(): Promise<void> } {
  const schema = options.schema ?? 'dolfinhos';
  if (!IDENTIFIER.test(schema)) throw new Error(`Nome de schema inválido: "${schema}".`);
  const { client } = options;
  const keep = options.keep ?? REPORTS_PER_SCHEDULE;
  return {
    async migrate() {
      await client.query(createReportsTableSQL(schema));
    },
    async save(r) {
      await client.query(
        `insert into ${schema}.reports (id, tenant_id, schedule_id, title, at, status, text, artifacts, session_id, error)
         values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)`,
        [r.id, r.tenantId, r.scheduleId, r.title, r.at, r.status, r.text, JSON.stringify(r.artifacts), r.sessionId, r.error ?? null],
      );
      // Só os mais recentes da mesma tarefa ficam.
      await client.query(
        `delete from ${schema}.reports where id in (
           select id from ${schema}.reports where tenant_id is not distinct from $1 and schedule_id = $2 order by at desc offset $3)`,
        [r.tenantId, r.scheduleId, keep],
      );
    },
    async list({ tenantId, scheduleId, limit }) {
      const values: unknown[] = [reportLimit(limit)];
      const where = [tenantId === null ? 'tenant_id is null' : `tenant_id = $${values.push(tenantId)}`];
      if (scheduleId) where.push(`schedule_id = $${values.push(scheduleId)}`);
      const { rows } = await client.query(`select * from ${schema}.reports where ${where.join(' and ')} order by at desc limit $1`, values);
      return rows.map(fromRow);
    },
  };
}
