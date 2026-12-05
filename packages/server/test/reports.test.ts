import { analysisTools, createInMemoryAdapter, createInMemoryEventBus, createInMemoryJobQueue, createInMemoryReportStore, createInMemorySettingsStore, createPod, defineQuery, type Actor, type ScheduledReport } from '@dolfinhos/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { scriptedModel } from '../../core/test/helpers.js';
import { createDolfinhos } from '../src/index.js';

type Ctx = { actor: Actor; channel: string };
afterEach(() => vi.useRealTimers());

describe('relatórios agendados', () => {
  it('a tarefa marcada como relatório guarda o texto final e o gráfico, avisa as telas e chama onReport', async () => {
    const vendas = defineQuery({
      name: 'vendas_por_mes',
      title: 'Vendas por mês',
      description: 'Total vendido por mês.',
      parameters: z.object({}),
      columns: [
        { key: 'mes', label: 'Mês' },
        { key: 'total', label: 'Total', type: 'money' },
      ],
      run: async (_p, { tenantId }) => (tenantId === 't1' ? [{ mes: 'Out', total: 24310 }, { mes: 'Nov', total: 27120.9 }] : []),
    });
    const tools = analysisTools<Ctx>([vendas]);
    const model = scriptedModel([
      { text: 'Vou consultar.', toolCalls: [{ name: 'vendas_por_mes', input: { mostrar: { como: 'barras', titulo: 'Vendas por mês' } } }] },
      { text: 'Novembro vendeu R$ 27,1 mil, 11% acima de outubro.' },
    ]);
    const pod = createPod({ name: 'app', entryAgentId: 'a', capabilities: tools, agents: [{ id: 'a', name: 'A', model, systemPrompt: 's', capabilities: { names: ['vendas_por_mes'] } }] });
    const queue = createInMemoryJobQueue();
    const reports = createInMemoryReportStore();
    const bus = createInMemoryEventBus();
    const notices: string[] = [];
    bus.subscribe((m) => void notices.push(m.type));
    const sent: ScheduledReport[] = [];
    const d = createDolfinhos<Ctx>({
      pod,
      memory: createInMemoryAdapter(),
      settings: createInMemorySettingsStore(),
      queue,
      bus,
      reports,
      onReport: (r) => void sent.push(r),
      serviceContext: ({ tenantId, actor, channel }) => ({ actor: { ...actor, tenantId }, channel }),
    });

    await d.settings.set('t1', { rules: [], schedules: [{ id: 'vendas', cron: '0 8 * * 1', instruction: 'Resuma as vendas do mês.', description: 'Vendas da semana', report: true }] });
    const [job] = await queue.list({ type: 'schedule' });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(Date.parse(job!.runAt) + 1000));
    await d.runJobs();

    const [saved] = await d.reports.list({ tenantId: 't1' });
    expect(saved).toMatchObject({ scheduleId: 'vendas', title: 'Vendas da semana', status: 'completed', text: 'Novembro vendeu R$ 27,1 mil, 11% acima de outubro.' });
    expect(saved!.artifacts).toEqual([expect.objectContaining({ kind: 'chart', title: 'Vendas por mês', rows: [{ mes: 'Out', total: 24310 }, { mes: 'Nov', total: 27120.9 }] })]);
    expect(sent).toEqual([saved]);
    expect(notices).toContain('reports.changed');
    expect(JSON.stringify(model.doStreamCalls[0]!.prompt)).toContain('relatório para a equipe');
    expect(await d.reports.list({ tenantId: 't2' })).toEqual([]);
  });

  it('tarefa comum não vira relatório', async () => {
    const pod = createPod({ name: 'app', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model: scriptedModel([{ text: 'ok' }]), systemPrompt: 's' }] });
    const queue = createInMemoryJobQueue();
    const d = createDolfinhos<Ctx>({ pod, memory: createInMemoryAdapter(), settings: createInMemorySettingsStore(), queue, reports: createInMemoryReportStore(), serviceContext: ({ tenantId, actor, channel }) => ({ actor: { ...actor, tenantId }, channel }) });
    await d.settings.set('t1', { rules: [], schedules: [{ id: 'x', cron: '0 8 * * 1', instruction: 'Revise os chamados.' }] });
    const [job] = await queue.list({ type: 'schedule' });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(Date.parse(job!.runAt) + 1000));
    await d.runJobs();
    expect(await d.reports.list({ tenantId: 't1' })).toEqual([]);
  });
});
