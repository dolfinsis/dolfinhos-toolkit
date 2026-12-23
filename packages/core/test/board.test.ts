import { describe, expect, it } from 'vitest';
import { boardTools, createInMemoryTaskStore, TaskConflictError, taskInputSchema } from '../src/index.js';

const user = { actor: { type: 'user' as const, id: 'ana', tenantId: 't1', name: 'Ana' }, channel: 'app' };
const service = { actor: { type: 'service' as const, id: 'board:x', tenantId: 't1' }, channel: 'task' };
const meta = { agentId: 'orquestrador', operatorId: 'chefe', toolCallId: '1', screen: {} };
const tool = (name: string) => boardTools({ store: createInMemoryTaskStore() }).find((t) => t.name === name)!;

describe('quadro de tarefas', () => {
  it('cria missão com subtarefas, separa empresas e recusa versão velha', async () => {
    const store = createInMemoryTaskStore();
    const mission = await store.create({ tenantId: 't1', title: 'Fechar o mês', dueAt: '2026-12-31T18:00:00.000Z' });
    await store.create({ tenantId: 't1', title: 'Conferir notas', parentId: mission.id });
    await store.create({ tenantId: 't2', title: 'De outra empresa' });
    expect(await store.list({ tenantId: 't1', parentId: mission.id })).toHaveLength(1);
    expect(await store.get('t2', mission.id)).toBeNull();
    const next = await store.update('t1', mission.id, { status: 'waiting', note: { by: 'Ana', text: 'Falta o extrato' } }, mission.version);
    expect(next.notes[0]!.text).toBe('Falta o extrato');
    await expect(store.update('t1', mission.id, { status: 'done' }, mission.version)).rejects.toBeInstanceOf(TaskConflictError);
  });

  it('o worker só pega tarefa aberta de operador cujo horário chegou, e retoma a abandonada', async () => {
    const store = createInMemoryTaskStore();
    const ready = await store.create({ tenantId: 't1', title: 'Cobrar cliente', assignee: { type: 'operator', id: 'financeiro' } });
    await store.create({ tenantId: 't1', title: 'Para pessoa', assignee: { type: 'user', id: 'ana' } });
    await store.create({ tenantId: 't1', title: 'Mais tarde', assignee: { type: 'operator', id: 'financeiro' }, nextCheckAt: new Date(Date.now() + 3_600_000).toISOString() });
    const claimed = await store.claim({ limit: 10, leaseMs: 60_000 });
    expect(claimed.map((t) => t.id)).toEqual([ready.id]);
    expect(claimed[0]).toMatchObject({ status: 'doing', runs: 1 });
    expect(await store.claim({})).toHaveLength(0);
    await store.update('t1', ready.id, { lockedUntil: new Date(Date.now() - 1).toISOString() });
    expect((await store.claim({}))[0]).toMatchObject({ id: ready.id, runs: 2 });
  });

  it('pessoa não passa tarefa para operador pela conversa; serviço passa', async () => {
    const store = createInMemoryTaskStore();
    const [, create, update] = boardTools({ store });
    await expect(create!.execute({ titulo: 'Ligar para o cliente', responsavel: 'operador:vendas' }, user, meta)).rejects.toThrow(/não pode passar/);
    const made = (await create!.execute({ titulo: 'Ligar para o cliente', responsavel: 'pessoa:ana' }, user, meta)) as { id: string };
    expect((await store.get('t1', made.id))!.createdBy).toMatchObject({ id: 'ana' });
    await update!.execute({ id: made.id, responsavel: 'operador:vendas', relato: 'Passei para vendas' }, service, meta);
    const task = (await store.get('t1', made.id))!;
    expect(task.assignee).toEqual({ type: 'operator', id: 'vendas' });
    expect(task.notes[0]).toMatchObject({ by: 'chefe', text: 'Passei para vendas' });
  });

  it('revisar depois guarda o ponto de retomada e solta a tarefa', async () => {
    const store = createInMemoryTaskStore();
    const [view, , update] = boardTools({ store });
    const task = await store.create({ tenantId: 't1', title: 'Acompanhar pedido', assignee: { type: 'operator', id: 'vendas' } });
    await store.claim({});
    await update!.execute({ id: task.id, revisar_em_horas: 2, ponto_de_retomada: 'Esperando resposta do fornecedor' }, service, meta);
    const next = (await store.get('t1', task.id))!;
    expect(next).toMatchObject({ status: 'open', checkpoint: 'Esperando resposta do fornecedor', lockedUntil: null });
    expect(Date.parse(next.nextCheckAt!)).toBeGreaterThan(Date.now() + 3_500_000);
    const shown = (await view!.execute({ id: task.id }, service, meta)) as { tarefa: { ponto_de_retomada: string } };
    expect(shown.tarefa.ponto_de_retomada).toBe('Esperando resposta do fornecedor');
  });

  it('a tela não marca "em andamento" à mão e valida responsável', () => {
    expect(taskInputSchema.safeParse({ title: 'Ok', status: 'doing' }).success).toBe(false);
    expect(taskInputSchema.safeParse({ title: 'Tarefa', assignee: { type: 'robo', id: 'x' } }).success).toBe(false);
    expect(taskInputSchema.safeParse({ title: 'Tarefa', assignee: { type: 'operator', id: 'vendas' } }).success).toBe(true);
    expect(tool('quadro_ver').kind).toBe('read');
  });

  it('um usuário não devolve pela conversa a tarefa de um operador; o serviço devolve', async () => {
    const store = createInMemoryTaskStore();
    const task = await store.create({ tenantId: 't1', title: 'Cobrar', status: 'waiting', assignee: { type: 'operator', id: 'financeiro' } });
    const update = boardTools({ store }).find((t) => t.name === 'quadro_atualizar')!;
    for (const input of [{ situacao: 'aberta' }, { revisar_em_horas: 1 }]) {
      await expect((async () => update.execute({ id: task.id, ponto_de_retomada: 'faça X', ...input }, user as any, meta as any))()).rejects.toThrow('devolver tarefas');
    }
    expect((await store.get('t1', task.id))!.checkpoint ?? null).toBeNull();
    await update.execute({ id: task.id, relato: 'Cliente ligou' }, user as any, meta as any);
    await update.execute({ id: task.id, situacao: 'aberta' }, service as any, meta as any);
    expect((await store.get('t1', task.id))!.status).toBe('open');
  });
});
