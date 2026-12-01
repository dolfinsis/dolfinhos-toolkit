import type { UsageStore, UsageTotals } from '@dolfinhos/core';
import type { PostgresGovernanceOptions } from './governance.js';

const IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/** SQL da tabela de uso, para rodar na ferramenta de migração. */
export function createUsageTableSQL(schema = 'dolfinhos') {
  if (!IDENTIFIER.test(schema)) throw new Error(`Nome de schema inválido: "${schema}".`);
  return `
create schema if not exists ${schema};
create table if not exists ${schema}.usage (
  id text primary key,
  tenant_id text,
  at timestamptz not null,
  session_id text not null,
  run_id text not null,
  pod text not null,
  channel text,
  actor jsonb,
  model text not null,
  calls integer not null,
  input_tokens integer not null,
  cached_input_tokens integer not null,
  output_tokens integer not null,
  cost double precision
);
create index if not exists usage_tenant_at_idx on ${schema}.usage (tenant_id, at);
`.trim();
}

const totals = (row: Record<string, any>): UsageTotals => ({
  runs: Number(row.runs),
  calls: Number(row.calls),
  inputTokens: Number(row.input_tokens),
  cachedInputTokens: Number(row.cached_input_tokens),
  outputTokens: Number(row.output_tokens),
  cost: Number(row.cost),
  unpricedCalls: Number(row.unpriced_calls),
});

export function createPostgresUsageStore(options: PostgresGovernanceOptions): UsageStore & { migrate(): Promise<void> } {
  const schema = options.schema ?? 'dolfinhos';
  if (!IDENTIFIER.test(schema)) throw new Error(`Nome de schema inválido: "${schema}".`);
  const { client } = options;
  const aggregates = `count(distinct run_id) runs, coalesce(sum(calls), 0) calls, coalesce(sum(input_tokens), 0) input_tokens,
    coalesce(sum(cached_input_tokens), 0) cached_input_tokens, coalesce(sum(output_tokens), 0) output_tokens,
    coalesce(sum(cost), 0) cost, coalesce(sum(calls) filter (where cost is null), 0) unpriced_calls`;

  return {
    async migrate() {
      await client.query(createUsageTableSQL(schema));
    },

    async append(records) {
      for (const r of records) {
        await client.query(
          `insert into ${schema}.usage (id, tenant_id, at, session_id, run_id, pod, channel, actor, model, calls, input_tokens, cached_input_tokens, output_tokens, cost)
           values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13, $14)`,
          [r.id, r.tenantId, r.at, r.sessionId, r.runId, r.pod, r.channel, r.actor ? JSON.stringify(r.actor) : null, r.model, r.calls, r.inputTokens, r.cachedInputTokens, r.outputTokens, r.cost],
        );
      }
    },

    async totalCost(q) {
      const tenant = q.tenantId === null ? 'tenant_id is null' : 'tenant_id = $3';
      const values = q.tenantId === null ? [q.from, q.to] : [q.from, q.to, q.tenantId];
      const { rows } = await client.query(`select coalesce(sum(cost), 0) as cost from ${schema}.usage where ${tenant} and at >= $1 and at < $2`, values);
      return Number(rows[0]?.cost ?? 0);
    },

    async summary(q) {
      const tenant = q.tenantId === null ? 'tenant_id is null' : 'tenant_id = $3';
      const values = q.tenantId === null ? [q.from, q.to] : [q.from, q.to, q.tenantId];
      const where = `where ${tenant} and at >= $1 and at < $2`;
      const by = (expr: string) => client.query(`select ${expr} as key, ${aggregates} from ${schema}.usage ${where} group by 1`, values);
      const [total, day, model, channel] = await Promise.all([
        client.query(`select ${aggregates} from ${schema}.usage ${where}`, values),
        by(`to_char(at at time zone 'UTC', 'YYYY-MM-DD')`),
        by('model'),
        by(`coalesce(channel, 'app')`),
      ]);
      const sorted = <T extends UsageTotals>(list: T[]) => list.sort((a, b) => b.cost - a.cost || b.calls - a.calls);
      return {
        total: totals(total.rows[0] ?? {}),
        byDay: day.rows.map((r) => ({ ...totals(r), day: r.key as string })).sort((a, b) => a.day.localeCompare(b.day)),
        byModel: sorted(model.rows.map((r) => ({ ...totals(r), model: r.key as string }))),
        byChannel: sorted(channel.rows.map((r) => ({ ...totals(r), channel: r.key as string }))),
      };
    },
  };
}
