import { TaskConflictError } from '@dolfinhos/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresTaskStore, createTasksTableSQL } from '../src/index.js';

const url = process.env.DOLFINHOS_TEST_DATABASE_URL;

describe('SQL do quadro', () => {
  it('recusa schema inválido', () => {
    expect(createTasksTableSQL('dolfinhos')).toContain('dolfinhos.tasks');
    expect(() => createTasksTableSQL('x; drop')).toThrow();
  });
});

describe.skipIf(!url)('quadro no Postgres (real)', () => {
  const pool = new pg.Pool({ connectionString: url });
  const schema = `dolfinhos_b_${Date.now()}`;
  const store = createPostgresTaskStore({ client: pool, schema });
  beforeAll(() => store.migrate());
  afterAll(async () => {
    await pool.query(`drop schema if exists ${schema} cascade`);
    await pool.end();
  });

  it('missão, relatos, versão, empresas separadas e dois workers sem pegar a mesma', async () => {
    const mission = await store.create({ tenantId: 't1', title: 'Fechar o mês', dueAt: '2026-12-31T21:00:00.000Z' });
    const a = await store.create({ tenantId: 't1', title: 'A', parentId: mission.id, assignee: { type: 'operator', id: 'fin' } });
    await store.create({ tenantId: 't1', title: 'B', assignee: { type: 'operator', id: 'fin' } });
    await store.create({ tenantId: null, title: 'Sem empresa', assignee: { type: 'user', id: 'ana' } });
    expect((await store.list({ tenantId: 't1', parentId: mission.id })).map((t) => t.id)).toEqual([a.id]);
    expect(await store.list({ tenantId: null })).toHaveLength(1);
    expect(await store.get('t2', a.id)).toBeNull();

    const [w1, w2] = await Promise.all([store.claim({ limit: 1 }), store.claim({ limit: 1 })]);
    expect(w1).toHaveLength(1);
    expect(w2).toHaveLength(1);
    expect(w1[0]!.id).not.toBe(w2[0]!.id);
    expect(await store.claim({})).toEqual([]);

    const noted = await store.update('t1', a.id, { status: 'waiting', lockedUntil: null, checkpoint: 'parei aqui', note: { by: 'fin', text: 'falta extrato' } });
    expect(noted).toMatchObject({ status: 'waiting', checkpoint: 'parei aqui', notes: [{ by: 'fin', text: 'falta extrato' }] });
    await expect(store.update('t1', a.id, { status: 'done' }, a.version)).rejects.toBeInstanceOf(TaskConflictError);
    for (let i = 0; i < 55; i++) await store.update('t1', a.id, { note: { by: 'x', text: `n${i}` } });
    const many = (await store.get('t1', a.id))!;
    expect(many.notes).toHaveLength(50);
    expect(many.notes.at(-1)!.text).toBe('n54');
  });
});
