import { chunkText, MAX_FACTS_PER_SUBJECT, normalizeText, searchTerms, type Fact, type FactStore, type KnowledgeDoc, type KnowledgeStore } from '@dolfinhos/core';
import type { PostgresGovernanceOptions } from './governance.js';

const IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const schemaOf = (options: PostgresGovernanceOptions) => {
  const schema = options.schema ?? 'dolfinhos';
  if (!IDENTIFIER.test(schema)) throw new Error(`Nome de schema inválido: "${schema}".`);
  return schema;
};
/** Chave da empresa nas tabelas (tenant nulo vira ''), para poder fazer parte da chave primária. */
const tenantKey = (tenantId: string | null) => tenantId ?? '';
const json = (value: unknown) => (typeof value === 'string' ? JSON.parse(value) : value);

/**
 * SQL das tabelas de conhecimento e memória. A busca usa o full-text do
 * Postgres em português sobre o texto sem acento (sem extensões).
 */
export function createKnowledgeTablesSQL(schema = 'dolfinhos') {
  if (!IDENTIFIER.test(schema)) throw new Error(`Nome de schema inválido: "${schema}".`);
  return `
create schema if not exists ${schema};
create table if not exists ${schema}.knowledge_docs (
  tenant_key text not null,
  id text not null,
  tenant_id text,
  title text not null,
  content text not null,
  audience text not null,
  tags jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by text,
  primary key (tenant_key, id)
);
create table if not exists ${schema}.knowledge_chunks (
  tenant_key text not null,
  doc_id text not null,
  idx integer not null,
  text text not null,
  search tsvector not null
);
create unique index if not exists knowledge_chunks_key on ${schema}.knowledge_chunks (tenant_key, doc_id, idx);
create index if not exists knowledge_chunks_search_idx on ${schema}.knowledge_chunks using gin (search);
create table if not exists ${schema}.facts (
  id text primary key,
  tenant_key text not null,
  tenant_id text,
  subject_type text not null,
  subject_id text not null,
  subject_label text,
  text text not null,
  created_at timestamptz not null default now(),
  created_by jsonb
);
create index if not exists facts_subject_idx on ${schema}.facts (tenant_key, subject_type, subject_id, created_at desc);
`.trim();
}

const docFromRow = (row: Record<string, any>): KnowledgeDoc => ({
  id: row.id,
  tenantId: row.tenant_id,
  title: row.title,
  content: row.content,
  audience: row.audience,
  tags: json(row.tags) ?? [],
  updatedAt: new Date(row.updated_at).toISOString(),
  ...(row.updated_by ? { updatedBy: row.updated_by } : {}),
});

export function createPostgresKnowledgeStore(options: PostgresGovernanceOptions): KnowledgeStore & { migrate(): Promise<void> } {
  const schema = schemaOf(options);
  const { client } = options;
  return {
    async migrate() {
      await client.query(createKnowledgeTablesSQL(schema));
    },

    async list(tenantId) {
      const { rows } = await client.query(`select * from ${schema}.knowledge_docs where tenant_key = $1 order by title limit 1000`, [tenantKey(tenantId)]);
      return rows.map(docFromRow);
    },

    async get(tenantId, id) {
      const { rows } = await client.query(`select * from ${schema}.knowledge_docs where tenant_key = $1 and id = $2`, [tenantKey(tenantId), id]);
      return rows[0] ? docFromRow(rows[0]) : null;
    },

    async save(doc) {
      const chunks = chunkText(doc.content);
      // Um comando só: o documento e os trechos mudam juntos.
      const { rows } = await client.query(
        `with doc as (
           insert into ${schema}.knowledge_docs (tenant_key, id, tenant_id, title, content, audience, tags, updated_at, updated_by)
           values ($1, $2, $3, $4, $5, $6, $7::jsonb, now(), $8)
           on conflict (tenant_key, id) do update set title = excluded.title, content = excluded.content, audience = excluded.audience,
             tags = excluded.tags, updated_at = now(), updated_by = excluded.updated_by
           returning *
         ), extra as (
           -- Trechos além do novo tamanho saem; os outros são sobrescritos pela posição. Duas gravações
           -- ao mesmo tempo esperam uma pela outra em cada trecho, e a última vence inteira.
           delete from ${schema}.knowledge_chunks where tenant_key = $1 and doc_id = $2 and idx >= cardinality($9::text[])
         ), fresh as (
           insert into ${schema}.knowledge_chunks (tenant_key, doc_id, idx, text, search)
           select $1, $2, c.idx - 1, c.text, to_tsvector('portuguese', c.norm)
             from unnest($9::text[], $10::text[]) with ordinality as c(text, norm, idx)
           on conflict (tenant_key, doc_id, idx) do update set text = excluded.text, search = excluded.search
         )
         select * from doc`,
        [
          tenantKey(doc.tenantId),
          doc.id,
          doc.tenantId,
          doc.title,
          doc.content,
          doc.audience,
          JSON.stringify(doc.tags),
          doc.updatedBy ?? null,
          chunks,
          chunks.map((c) => normalizeText(`${doc.title}\n${c}`)),
        ],
      );
      return docFromRow(rows[0]);
    },

    async remove(tenantId, id) {
      await client.query(
        `with gone as (delete from ${schema}.knowledge_chunks where tenant_key = $1 and doc_id = $2)
         delete from ${schema}.knowledge_docs where tenant_key = $1 and id = $2`,
        [tenantKey(tenantId), id],
      );
    },

    async search({ tenantId, query, audience, limit = 4 }) {
      const terms = searchTerms(query);
      if (!terms.length) return [];
      // Termos só com [a-z0-9] (searchTerms), então montar o tsquery não abre injeção de sintaxe.
      const tsquery = terms.map((t) => `${t}:*`).join(' | ');
      const { rows } = await client.query(
        `select * from (
           select distinct on (c.doc_id) c.doc_id, d.title, c.text, ts_rank_cd(c.search, q) as score
             from ${schema}.knowledge_chunks c
             join ${schema}.knowledge_docs d on d.tenant_key = c.tenant_key and d.id = c.doc_id,
                  to_tsquery('portuguese', $2) q
            where c.tenant_key = $1 and c.search @@ q and ($3 = 'internal' or d.audience = 'all')
            order by c.doc_id, score desc
         ) best order by score desc limit $4`,
        [tenantKey(tenantId), tsquery, audience, Math.min(Math.max(limit, 1), 20)],
      );
      return rows.map((r) => ({ docId: r.doc_id, title: r.title, excerpt: r.text, score: Number(r.score) }));
    },
  };
}

const factFromRow = (row: Record<string, any>): Fact => ({
  id: row.id,
  tenantId: row.tenant_id,
  subject: { type: row.subject_type, id: row.subject_id, ...(row.subject_label ? { label: row.subject_label } : {}) },
  text: row.text,
  createdAt: new Date(row.created_at).toISOString(),
  createdBy: json(row.created_by) ?? null,
});

export function createPostgresFactStore(options: PostgresGovernanceOptions): FactStore & { migrate(): Promise<void> } {
  const schema = schemaOf(options);
  const { client } = options;
  return {
    async migrate() {
      await client.query(createKnowledgeTablesSQL(schema));
    },

    async list({ tenantId, subject, limit = MAX_FACTS_PER_SUBJECT }) {
      const { rows } = await client.query(
        `select * from ${schema}.facts where tenant_key = $1 and subject_type = $2 and subject_id = $3 order by created_at desc limit $4`,
        [tenantKey(tenantId), subject.type, subject.id, Math.min(Math.max(limit, 1), MAX_FACTS_PER_SUBJECT)],
      );
      return rows.map(factFromRow);
    },

    async subjects({ tenantId, type, limit = 200 }) {
      const { rows } = await client.query(
        `select subject_type, subject_id, (array_agg(subject_label order by created_at desc))[1] as label, count(*) as count, max(created_at) as last_at
           from ${schema}.facts where tenant_key = $1 and ($2::text is null or subject_type = $2)
          group by 1, 2 order by last_at desc limit $3`,
        [tenantKey(tenantId), type ?? null, Math.min(Math.max(limit, 1), 1000)],
      );
      return rows.map((r) => ({
        type: r.subject_type,
        id: r.subject_id,
        ...(r.label ? { label: r.label } : {}),
        count: Number(r.count),
        lastAt: new Date(r.last_at).toISOString(),
      }));
    },

    async get(tenantId, id) {
      const { rows } = await client.query(`select * from ${schema}.facts where tenant_key = $1 and id = $2`, [tenantKey(tenantId), id]);
      return rows[0] ? factFromRow(rows[0]) : null;
    },

    async add(fact) {
      const { rows } = await client.query(
        `with fresh as (
           insert into ${schema}.facts (id, tenant_key, tenant_id, subject_type, subject_id, subject_label, text, created_at, created_by)
           values ($1, $2, $3, $4, $5, $6, $7, now(), $8::jsonb) returning *
         ), trimmed as (
           delete from ${schema}.facts where id in (
             select id from ${schema}.facts where tenant_key = $2 and subject_type = $4 and subject_id = $5
              order by created_at desc offset $9
           )
         )
         select * from fresh`,
        [
          crypto.randomUUID(),
          tenantKey(fact.tenantId),
          fact.tenantId,
          fact.subject.type,
          fact.subject.id,
          fact.subject.label ?? null,
          fact.text,
          fact.createdBy ? JSON.stringify(fact.createdBy) : null,
          MAX_FACTS_PER_SUBJECT - 1,
        ],
      );
      return factFromRow(rows[0]);
    },

    async remove(tenantId, id) {
      await client.query(`delete from ${schema}.facts where tenant_key = $1 and id = $2`, [tenantKey(tenantId), id]);
    },
  };
}
