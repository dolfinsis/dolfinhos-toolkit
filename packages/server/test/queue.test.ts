import { createInMemoryAdapter, createInMemoryJobQueue, createInMemorySettingsStore, createPod, type Actor } from '@dolfinhos/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { scriptedModel } from '../../core/test/helpers.js';
import { createDolfinhos, SettingsValidationError, type RunFinishedInfo } from '../src/index.js';

type Ctx = { actor: Actor; channel: string };

function setup(steps: Parameters<typeof scriptedModel>[0] = [], extra: Partial<Parameters<typeof createDolfinhos<Ctx>>[0]> = {}) {
  const model = scriptedModel(steps);
  const pod = createPod({ name: 'app', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model, systemPrompt: 's' }] });
  const queue = createInMemoryJobQueue();
  const finished: RunFinishedInfo<Ctx>[] = [];
  const dolfinhos = createDolfinhos<Ctx>({
    pod,
    pods: { bot: pod },
    memory: createInMemoryAdapter(),
    settings: createInMemorySettingsStore(),
    queue,
    serviceContext: ({ tenantId, actor, channel }) => ({ actor: { ...actor, tenantId }, channel }),
    onRunFinished: (info) => void finished.push(info),
    events: { 'pedido.criado': { description: 'Novo pedido' } },
    triggers: [{ id: 'avisar', event: 'pedido.criado', instruction: (p) => `Confira o pedido ${String(p.id)}.` }],
    ...extra,
  });
  return { dolfinhos, queue, model, finished };
}

afterEach(() => vi.useRealTimers());

describe('fila', () => {
  it('webhook entregue duas vezes vira uma execução; a resposta sai no onRunFinished', async () => {
    const { dolfinhos, queue, finished } = setup([{ text: 'Seu pedido sai hoje.' }]);
    const args = { tenantId: 't1', actor: { type: 'service', id: 'whatsapp' } as Actor, channel: 'bot', pod: 'bot', message: 'cadê meu pedido?', sessionKey: 'whatsapp:5598', meta: { contato: 'Zé' } };
    expect(await dolfinhos.enqueueChat({ ...args, key: 'wamid.1' })).toMatchObject({ created: true });
    expect(await dolfinhos.enqueueChat({ ...args, key: 'wamid.1' })).toMatchObject({ created: false });
    expect(await dolfinhos.runJobs()).toBe(1);
    expect(await dolfinhos.runJobs()).toBe(0);
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({ source: 'chat', pod: 'bot', tenantId: 't1', meta: { contato: 'Zé' }, result: { status: 'completed', text: 'Seu pedido sai hoje.' } });
    expect((await queue.list({ status: 'done' })).map((j) => j.type)).toEqual(['chat']);
  });

  it('com fila, eventos só enfileiram; a chave do evento evita repetir', async () => {
    const { dolfinhos, finished } = setup([{ text: 'Conferido.' }]);
    expect(await dolfinhos.emit('pedido.criado', { tenantId: 't1', payload: { id: 7 }, key: 'evt-1' })).toEqual([]);
    await dolfinhos.emit('pedido.criado', { tenantId: 't1', payload: { id: 7 }, key: 'evt-1' });
    expect(finished).toHaveLength(0);
    await dolfinhos.runJobs();
    expect(finished.map((f) => f.source)).toEqual(['event']);
  });

  it('falha repete com espera e desiste depois das tentativas', async () => {
    const handled = vi.fn(async () => {
      throw new Error('ERP fora do ar (token sk-abcdefghijklmnopqrstuvwxyz)');
    });
    const { dolfinhos, queue } = setup([], { jobs: { sincronizar: handled }, onError: () => {} });
    await queue.enqueue({ type: 'sincronizar', tenantId: 't1', payload: {}, maxAttempts: 2 });
    await dolfinhos.runJobs();
    const [job] = await queue.list({});
    expect(job).toMatchObject({ status: 'queued', attempts: 1 });
    expect(job!.lastError).not.toContain('sk-abcdefghijklmnopqrstuvwxyz');
    expect(Date.parse(job!.runAt) - Date.now()).toBeGreaterThan(20_000);
    await queue.fail(job!.id, 'x', new Date(0)); // vence agora
    await dolfinhos.runJobs();
    expect((await queue.list({}))[0]).toMatchObject({ status: 'failed', attempts: 2 });
    expect(handled).toHaveBeenCalledTimes(2);
  });

  it('o worker roda sozinho até parar', async () => {
    const { dolfinhos, finished } = setup([{ text: 'ok' }]);
    await dolfinhos.enqueueChat({ tenantId: 't1', actor: { type: 'service', id: 'bot' }, channel: 'bot', message: 'oi', sessionKey: 'k' });
    const worker = dolfinhos.startWorker({ pollMs: 10 });
    await vi.waitFor(() => expect(finished).toHaveLength(1));
    await worker.stop();
  });
});

describe('agenda das empresas', () => {
  it('valida a agenda, põe o próximo horário na fila, roda como serviço e já agenda o seguinte', async () => {
    const { dolfinhos, queue, finished, model } = setup([{ text: 'Revisei 3 chamados parados.' }]);
    await expect(dolfinhos.settings.set('t1', { rules: [], schedules: [{ id: 'x', cron: '0 8 * *', instruction: 'Revise os chamados.' }] })).rejects.toBeInstanceOf(SettingsValidationError);
    await expect(dolfinhos.settings.set('t1', { rules: [], schedules: [{ id: 'x', cron: '* * * * *', instruction: 'Revise os chamados.' }] })).rejects.toThrow(/5 minutos/);

    await dolfinhos.settings.set('t1', { rules: [], schedules: [{ id: 'chamados', cron: '0 8 * * 1-5', operator: 'marina', instruction: 'Revise chamados parados há 48h.' }] });
    const [job] = await queue.list({ type: 'schedule' });
    expect(job).toMatchObject({ tenantId: 't1', status: 'queued', payload: { schedule: 'chamados', timeZone: 'America/Sao_Paulo' } });
    expect(new Date(job!.runAt).getUTCHours()).toBe(11); // 8h em Brasília
    expect((await dolfinhos.schedules.upcoming('t1'))[0]).toEqual({ id: 'chamados', nextRunAt: job!.runAt });
    // Salvar de novo não duplica.
    await dolfinhos.schedules.sync('t1');
    expect(await queue.list({ type: 'schedule' })).toHaveLength(1);

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(Date.parse(job!.runAt) + 1000));
    await dolfinhos.runJobs();
    expect(finished[0]).toMatchObject({ source: 'schedule', actor: { type: 'service', id: 'schedule:chamados' }, result: { text: 'Revisei 3 chamados parados.' } });
    expect(JSON.stringify(model.doStreamCalls[0]!.prompt)).toContain('operador \\"marina\\"');
    const queued = await queue.list({ type: 'schedule', status: 'queued' });
    expect(queued).toHaveLength(1);
    expect(Date.parse(queued[0]!.runAt)).toBeGreaterThan(Date.parse(job!.runAt));
  });

  it('agenda pausada ou com outro horário não roda o trabalho antigo', async () => {
    const { dolfinhos, queue, finished } = setup([{ text: 'x' }]);
    await dolfinhos.settings.set('t1', { rules: [], schedules: [{ id: 'r', cron: '0 8 * * *', instruction: 'Relatório do dia.' }] });
    const [old] = await queue.list({ type: 'schedule' });
    await dolfinhos.settings.set('t1', { rules: [], schedules: [{ id: 'r', cron: '0 9 * * *', instruction: 'Relatório do dia.', enabled: false }] });
    expect(await queue.list({ type: 'schedule' })).toHaveLength(1); // pausada: nada novo
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(Date.parse(old!.runAt) + 1000));
    await dolfinhos.runJobs();
    expect(finished).toHaveLength(0);
    expect((await queue.list({}))[0]).toMatchObject({ status: 'done' });
  });
});
