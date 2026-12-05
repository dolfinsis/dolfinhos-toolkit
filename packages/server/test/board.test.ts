import { boardTools, createInMemoryAdapter, createInMemoryTaskStore, createPod, MAX_TASK_RUNS, TaskConflictError, type Actor } from '@dolfinhos/core';
import { describe, expect, it } from 'vitest';
import { scriptedModel, type ScriptedStep } from '../../core/test/helpers.js';
import { createDolfinhos, SettingsValidationError, type RunFinishedInfo } from '../src/index.js';

type Ctx = { actor: Actor; channel: string };
const ana: Actor = { type: 'user', id: 'ana', tenantId: 't1', name: 'Ana' };

/** O roteiro é lido na hora de cada chamada: dá para acrescentar passos depois de saber o id da tarefa. */
function setup() {
  const steps: ScriptedStep[] = [];
  const board = createInMemoryTaskStore();
  const tools = boardTools<Ctx>({ store: board });
  const pod = createPod({
    name: 'app',
    entryAgentId: 'a',
    capabilities: tools,
    agents: [{ id: 'a', name: 'A', model: scriptedModel(steps), systemPrompt: 's', capabilities: { names: tools.map((t) => t.name) } }],
  });
  const finished: RunFinishedInfo<Ctx>[] = [];
  const dolfinhos = createDolfinhos<Ctx>({
    pod,
    memory: createInMemoryAdapter(),
    board,
    serviceContext: ({ tenantId, actor, channel }) => ({ actor: { ...actor, tenantId }, channel }),
    onRunFinished: (info) => void finished.push(info),
  });
  return { dolfinhos, board, steps, finished };
}

describe('quadro no servidor', () => {
  it('o worker roda a tarefa do operador como serviço e o operador conclui', async () => {
    const { dolfinhos, board, steps, finished } = setup();
    const task = await dolfinhos.board.save('t1', { title: 'Cobrar a fatura 12', assignee: { type: 'operator', id: 'financeiro' } }, ana);
    expect(task.createdBy).toMatchObject({ id: 'ana' });
    steps.push({ toolCalls: [{ name: 'quadro_atualizar', input: { id: task.id, situacao: 'concluida', relato: 'Fatura cobrada por e-mail' } }] }, { text: 'Feito.' });
    expect(await dolfinhos.runJobs()).toBe(1);
    const done = (await board.get('t1', task.id))!;
    expect(done).toMatchObject({ status: 'done', lockedUntil: null });
    expect(done.notes.at(-1)).toMatchObject({ text: 'Fatura cobrada por e-mail' });
    expect(finished[0]).toMatchObject({ source: 'board', actor: { type: 'service', id: `board:${task.id}` }, meta: { task: task.id, operator: 'financeiro' } });
    expect(await dolfinhos.runJobs()).toBe(0);
  });

  it('operador que termina sem atualizar devolve a tarefa para uma pessoa', async () => {
    const { dolfinhos, board, steps } = setup();
    const task = await dolfinhos.board.save('t1', { title: 'Conferir estoque', assignee: { type: 'operator', id: 'estoque' } }, ana);
    steps.push({ text: 'Vou ver isso.' });
    await dolfinhos.runJobs();
    const after = (await board.get('t1', task.id))!;
    expect(after.status).toBe('waiting');
    expect(after.notes.at(-1)).toMatchObject({ by: 'sistema' });
  });

  it('depois de muitas rodadas a tarefa vai para uma pessoa sem chamar a IA', async () => {
    const { dolfinhos, board, finished } = setup();
    const task = await dolfinhos.board.save('t1', { title: 'Acompanhar entrega', assignee: { type: 'operator', id: 'vendas' } }, ana);
    await board.update('t1', task.id, { runs: MAX_TASK_RUNS });
    await dolfinhos.runJobs();
    expect((await board.get('t1', task.id))!.status).toBe('waiting');
    expect(finished).toHaveLength(0);
  });

  it('a tela cria, comenta e muda com versão; mudar o responsável solta a tarefa', async () => {
    const { dolfinhos } = setup();
    const mission = await dolfinhos.board.save('t1', { title: 'Fechar o mês', dueAt: '2026-12-31T18:00:00-03:00' }, ana);
    const sub = await dolfinhos.board.save('t1', { title: 'Conferir notas', parentId: mission.id, note: 'Começar pelas de serviço' }, ana);
    expect(sub.notes[0]).toMatchObject({ by: 'Ana', text: 'Começar pelas de serviço' });
    expect(await dolfinhos.board.list('t1', { parentId: mission.id })).toHaveLength(1);
    const moved = await dolfinhos.board.save('t1', { id: sub.id, version: sub.version, assignee: { type: 'operator', id: 'contabil' } }, ana);
    expect(moved).toMatchObject({ assignee: { type: 'operator', id: 'contabil' }, runs: 0, nextCheckAt: null });
    await expect(dolfinhos.board.save('t1', { id: sub.id, version: sub.version, status: 'done' }, ana)).rejects.toBeInstanceOf(TaskConflictError);
    await expect(dolfinhos.board.save('t1', { title: 'x' }, ana)).rejects.toBeInstanceOf(SettingsValidationError);
    await expect(dolfinhos.board.save('t1', { title: 'Órfã', parentId: 'nao-existe' }, ana)).rejects.toThrow(/missão/);
    expect(await dolfinhos.board.list('t2')).toHaveLength(0);
  });
  it('watch avisa a tela da própria empresa quando o quadro muda, sem conteúdo', async () => {
    const { dolfinhos } = setup();
    const abort = new AbortController();
    const watched = dolfinhos.watch('t1', abort.signal);
    if (!watched.ok) throw new Error('sem fluxo');
    const reader = watched.stream.getReader();
    const decoder = new TextDecoder();
    const read = async () => decoder.decode((await reader.read()).value);
    expect(await read()).toBe(': ok\n\n');
    await dolfinhos.board.save('t2', { title: 'De outra empresa' }, ana);
    const task = await dolfinhos.board.save('t1', { title: 'Separar pedidos' }, ana);
    const text = await read();
    expect(text).toBe(`event: board.changed\ndata: {"task":"${task.id}"}\n\n`);
    abort.abort();
    expect((await reader.read()).done).toBe(true);
  });
});
