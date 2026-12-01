import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresFactStore, createPostgresKnowledgeStore } from '../src/index.js';

const url = process.env.DOLFINHOS_TEST_DATABASE_URL;

describe.skipIf(!url)('conhecimento e memória no Postgres (real)', () => {
  const pool = new pg.Pool({ connectionString: url });
  const schema = `dolfinhos_kb_${Date.now()}`;
  const knowledge = createPostgresKnowledgeStore({ client: pool, schema });
  const facts = createPostgresFactStore({ client: pool, schema });
  beforeAll(() => knowledge.migrate());
  afterAll(async () => {
    await pool.query(`drop schema if exists ${schema} cascade`);
    await pool.end();
  });

  it('busca em português, sem acento, por trecho; respeita empresa e público', async () => {
    await knowledge.save({ id: 'trocas', tenantId: 't1', title: 'Política de trocas', content: `Introdução.\n\n${'x '.repeat(700)}\n\nTrocas e devoluções em até 7 dias corridos, com nota fiscal.`, audience: 'all', tags: ['pos-venda'] });
    await knowledge.save({ id: 'margem', tenantId: 't1', title: 'Descontos', content: 'Desconto máximo de 10%. Política interna.', audience: 'internal', tags: [] });
    await knowledge.save({ id: 'trocas', tenantId: 't2', title: 'Trocas', content: 'Trocas em 30 dias.', audience: 'all', tags: [] });

    const hits = await knowledge.search({ tenantId: 't1', query: 'Como faço a devolucao? Qual o prazo de troca?', audience: 'all' });
    expect(hits.map((h) => h.docId)).toEqual(['trocas']);
    expect(hits[0]!.excerpt).toContain('7 dias');
    expect((await knowledge.search({ tenantId: 't1', query: 'desconto', audience: 'all' })).length).toBe(0);
    expect((await knowledge.search({ tenantId: 't1', query: 'desconto', audience: 'internal' })).map((h) => h.docId)).toEqual(['margem']);
    // Sintaxe de tsquery no texto do cliente não quebra a busca.
    expect(await knowledge.search({ tenantId: 't1', query: "troca' | !(:* &", audience: 'all' })).toHaveLength(1);

    // Editar troca os trechos; excluir tira da busca.
    await knowledge.save({ id: 'trocas', tenantId: 't1', title: 'Política de trocas', content: 'Agora as trocas são em 15 dias.', audience: 'all', tags: [] });
    expect((await knowledge.search({ tenantId: 't1', query: 'troca', audience: 'all' }))[0]!.excerpt).toContain('15 dias');
    expect((await knowledge.list('t1')).map((d) => d.id)).toEqual(['margem', 'trocas']);
    await knowledge.remove('t1', 'trocas');
    expect(await knowledge.search({ tenantId: 't1', query: 'troca', audience: 'all' })).toEqual([]);
    expect(await knowledge.get('t2', 'trocas')).toMatchObject({ title: 'Trocas' });

    // Duas gravações ao mesmo tempo do mesmo documento não deixam trechos duplicados nem de versões antigas.
    const long = (word: string) => Array.from({ length: 4 }, (_, i) => `${word} ${i} ${'y '.repeat(500)}`).join('\n\n');
    await Promise.all([
      knowledge.save({ id: 'concorrente', tenantId: 't1', title: 'A', content: long('alfa'), audience: 'all', tags: [] }),
      knowledge.save({ id: 'concorrente', tenantId: 't1', title: 'B', content: long('beta'), audience: 'all', tags: [] }),
    ]);
    const { rows } = await pool.query(`select count(*)::int n, count(distinct idx)::int d from ${schema}.knowledge_chunks where doc_id = 'concorrente'`);
    expect(rows[0].n).toBe(rows[0].d);
    const winner = await knowledge.get('t1', 'concorrente');
    const chunks = await pool.query(`select text from ${schema}.knowledge_chunks where doc_id = 'concorrente'`);
    expect(chunks.rows.every((r: { text: string }) => r.text.startsWith(winner!.title === 'A' ? 'alfa' : 'beta'))).toBe(true);
  });

  it('guarda fatos por pessoa, corta os antigos e lista de quem há memória', async () => {
    const subject = { type: 'contact', id: 'c1', label: 'Zé' };
    for (let i = 0; i < 52; i++) await facts.add({ tenantId: 't1', subject, text: `fato ${i}`, createdBy: { type: 'service', id: 'bot' } });
    const list = await facts.list({ tenantId: 't1', subject });
    expect(list).toHaveLength(50);
    expect(list[0]).toMatchObject({ text: 'fato 51', subject: { label: 'Zé' }, createdBy: { id: 'bot' } });
    expect(await facts.subjects({ tenantId: 't1' })).toMatchObject([{ type: 'contact', id: 'c1', label: 'Zé', count: 50 }]);
    await facts.remove('t2', list[0]!.id); // outra empresa não apaga
    expect(await facts.get('t1', list[0]!.id)).not.toBeNull();
    await facts.remove('t1', list[0]!.id);
    expect(await facts.get('t1', list[0]!.id)).toBeNull();
  });
});
