import { MAX_EPISODES_PER_SCOPE, normalizeText, sameMemory, searchTerms, type MemoryItem, type MemoryItemQuery, type MemoryItemStore, type MemoryKind } from '@dolfinhos/core';
import type { PostgresGovernanceOptions } from './governance.js';

const IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const tenantKey = (tenantId: string | null) => tenantId ?? '';
const json = (value: unknown) => (typeof value === 'string' ? JSON.parse(value) : value);

export interface PostgresMemoryItemOptions extends PostgresGovernanceOptions {
  /**
   * Busca por significado com `pgvector` (opcional): a busca soma a
   * semelhança dos vetores ao full-text. Sem isto, só full-text, sem extensão.
   */
  embeddings?: {
    dimensions: number;
    embed(texts: string[]): Promise<number[][]>;
  };
}

/** SQL da tabela da memória de processos. Com `dimensions`, liga o `pgvector` e a coluna de vetores. */
export function createMemoryItemsTableSQL(schema = 'dolfinhos', dimensions?: number) {
  if (!IDENTIFIER.test(schema)) throw new Error(`Nome de schema inválido: "${schema}".`);
  if (dimensions !== undefined && (!Number.isInteger(dimensions) || dimensions < 1 || dimensions > 16000)) throw new Error('Dimensão de vetor inválida.');
  return `
create schema if not exists ${schema};
create table if not exists ${schema}.memory_items (
  id text primary key,
  tenant_key text not null,
  tenant_id text,
  kind text not null,
  scope_type text not null,
  scope_id text not null,
  scope_label text,
  audience text not null,
  title text not null,
  text text not null,
  status text not null,
  deny jsonb,
  expires_at timestamptz,
  reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by jsonb,
  reviewed_by text,
  search tsvector not null
);
create index if not exists memory_items_scope_idx on ${schema}.memory_items (tenant_key, kind, scope_type, scope_id, updated_at desc);
create index if not exists memory_items_search_idx on ${schema}.memory_items using gin (search);
${
  dimensions
    ? `create extension if not exists vector;
alter table ${schema}.memory_items add column if not exists embedding vector(${dimensions});`
    : ''
}`.trim();
}

const fromRow = (row: Record<string, any>): MemoryItem => ({
  id: row.id,
  tenantId: row.tenant_id,
  kind: row.kind,
  scope: { type: row.scope_type, id: row.scope_id, ...(row.scope_label ? { label: row.scope_label } : {}) },
  audience: row.audience,
  title: row.title,
  text: row.text,
  status: row.status,
  ...(row.deny ? { deny: json(row.deny) } : {}),
  expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
  ...(row.reason ? { reason: row.reason } : {}),
  createdAt: new Date(row.created_at).toISOString(),
  updatedAt: new Date(row.updated_at).toISOString(),
  createdBy: json(row.created_by) ?? null,
  ...(row.reviewed_by ? { reviewedBy: row.reviewed_by } : {}),
});

const kindsOf = (kind?: MemoryKind | MemoryKind[]) => (kind === undefined ? null : Array.isArray(kind) ? kind : [kind]);
const vector = (values: number[]) => `[${values.map((v) => (Number.isFinite(v) ? v : 0)).join(',')}]`;

/** Memória de processos no Postgres: full-text em português sem acento e, se configurado, `pgvector`. */
export function createPostgresMemoryItemStore(options: PostgresMemoryItemOptions): MemoryItemStore & { migrate(): Promise<void> } {
  const schema = options.schema ?? 'dolfinhos';
  if (!IDENTIFIER.test(schema)) throw new Error(`Nome de schema inválido: "${schema}".`);
  const { client, embeddings } = options;

  /** Filtros comuns de `list` e `search`, a partir do parâmetro `$first`. */
  const where = (q: MemoryItemQuery, first: number) => {
    const values: unknown[] = [tenantKey(q.tenantId), kindsOf(q.kind), q.status ?? null, q.audience === 'all', !!q.includeExpired];
    const scopes = q.scopes ?? null;
    values.push(scopes ? scopes.map((s) => s.type) : null, scopes ? scopes.map((s) => s.id) : null);
    const p = (n: number) => `$${first + n}`;
    const sql = `tenant_key = ${p(0)}
       and (${p(1)}::text[] is null or kind = any(${p(1)}::text[]))
       and (${p(2)}::text is null or status = ${p(2)})
       and (not ${p(3)}::boolean or audience = 'all')
       and (${p(4)}::boolean or expires_at is null or expires_at > now())
       and (${p(5)}::text[] is null or (scope_type, scope_id) in (select * from unnest(${p(5)}::text[], ${p(6)}::text[])))`;
    return { sql, values };
  };

  return {
    async migrate() {
      await client.query(createMemoryItemsTableSQL(schema, embeddings?.dimensions));
    },

    async list(q) {
      const w = where(q, 1);
      const { rows } = await client.query(`select * from ${schema}.memory_items where ${w.sql} order by updated_at desc limit $${w.values.length + 1}`, [
        ...w.values,
        Math.min(Math.max(q.limit ?? 200, 1), 1000),
      ]);
      return rows.map(fromRow);
    },

    async search(q) {
      const terms = searchTerms(q.query);
      const embedded = embeddings ? (await embeddings.embed([q.query]))[0] : undefined;
      if (!terms.length && !embedded) return [];
      const w = where({ ...q, status: 'active' }, 1);
      // Termos só com [a-z0-9] (searchTerms): montar o tsquery não abre injeção de sintaxe.
      const tsquery = terms.length ? terms.map((t) => `${t}:*`).join(' | ') : null;
      const n = w.values.length;
      const { rows } = await client.query(
        embedded
          ? `select *, coalesce(ts_rank_cd(search, to_tsquery('portuguese', $${n + 1})), 0) + greatest(0, 1 - (embedding <=> $${n + 2}::vector)) as score
               from ${schema}.memory_items
              where ${w.sql} and (($${n + 1}::text is not null and search @@ to_tsquery('portuguese', $${n + 1})) or embedding is not null)
              order by score desc limit $${n + 3}`
          : `select *, ts_rank_cd(search, to_tsquery('portuguese', $${n + 1})) as score
               from ${schema}.memory_items
              where ${w.sql} and search @@ to_tsquery('portuguese', $${n + 1})
              order by score desc, updated_at desc limit $${n + 2}`,
        embedded ? [...w.values, tsquery, vector(embedded), Math.min(Math.max(q.limit ?? 5, 1), 20)] : [...w.values, tsquery, Math.min(Math.max(q.limit ?? 5, 1), 20)],
      );
      return rows.map((r) => ({ ...fromRow(r), score: Number(r.score) }));
    },

    async get(tenantId, id) {
      const { rows } = await client.query(`select * from ${schema}.memory_items where tenant_key = $1 and id = $2`, [tenantKey(tenantId), id]);
      return rows[0] ? fromRow(rows[0]) : null;
    },

    async save(input) {
      let id = input.id;
      let status = input.status;
      if (!id && input.kind !== 'episode') {
        // Consolida: uma memória quase igual do mesmo tipo e escopo é atualizada no lugar de duplicada.
        const { rows } = await client.query(
          `select id, title, text, status from ${schema}.memory_items
            where tenant_key = $1 and kind = $2 and scope_type = $3 and scope_id = $4 order by updated_at desc limit 300`,
          [tenantKey(input.tenantId), input.kind, input.scope.type, input.scope.id],
        );
        const twin = rows.find((r) => sameMemory(r, input));
        if (twin) {
          id = twin.id;
          if (twin.status === 'active') status = 'active';
        }
      }
      const embedding = embeddings ? (await embeddings.embed([`${input.title}\n${input.text}`]))[0] : undefined;
      const values = [
        id ?? crypto.randomUUID(),
        tenantKey(input.tenantId),
        input.tenantId,
        input.kind,
        input.scope.type,
        input.scope.id,
        input.scope.label ?? null,
        input.audience,
        input.title,
        input.text,
        status,
        input.deny ? JSON.stringify(input.deny) : null,
        input.expiresAt,
        input.reason ?? null,
        input.createdBy ? JSON.stringify(input.createdBy) : null,
        input.reviewedBy ?? null,
        normalizeText(`${input.title}\n${input.text}`),
        ...(embedding ? [vector(embedding)] : []),
      ];
      const { rows } = await client.query(
        `insert into ${schema}.memory_items (id, tenant_key, tenant_id, kind, scope_type, scope_id, scope_label, audience, title, text, status, deny,
           expires_at, reason, created_by, reviewed_by, search${embedding ? ', embedding' : ''})
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15::jsonb, $16, to_tsvector('portuguese', $17)${embedding ? ', $18::vector' : ''})
         on conflict (id) do update set kind = excluded.kind, scope_type = excluded.scope_type, scope_id = excluded.scope_id,
           scope_label = excluded.scope_label, audience = excluded.audience, title = excluded.title, text = excluded.text, status = excluded.status,
           deny = excluded.deny, expires_at = excluded.expires_at, reason = excluded.reason, reviewed_by = excluded.reviewed_by,
           search = excluded.search${embedding ? ', embedding = excluded.embedding' : ''}, updated_at = now()
         where ${schema}.memory_items.tenant_key = excluded.tenant_key
         returning *`,
        values,
      );
      if (!rows[0]) throw new Error('Esta memória não existe nesta empresa.');
      if (input.kind === 'episode') {
        await client.query(
          `delete from ${schema}.memory_items where id in (
             select id from ${schema}.memory_items where tenant_key = $1 and kind = 'episode' and scope_type = $2 and scope_id = $3
              order by created_at desc offset $4)`,
          [tenantKey(input.tenantId), input.scope.type, input.scope.id, MAX_EPISODES_PER_SCOPE],
        );
      }
      return fromRow(rows[0]);
    },

    async remove(tenantId, id) {
      await client.query(`delete from ${schema}.memory_items where tenant_key = $1 and id = $2`, [tenantKey(tenantId), id]);
    },
  };
}
