import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { avatarFromSeed, createInMemoryOperatorStore, createInMemoryUsageStore, createOrchestrator, defaultChief, defineTool, operatorInputSchema, type UsageRecord } from '../src/index.js';
import { collect, scriptedModel } from './helpers.js';

const ctx = { actor: { type: 'user' as const, id: 'ana', tenantId: 't1' }, channel: 'app' };
const policies = [[{ match: {}, mode: 'auto' as const }]];

function setup(limits: Record<string, number>, workerSteps: Parameters<typeof scriptedModel>[0]) {
  const executed: string[] = [];
  const update = defineTool({
    name: 'atualizar_chamado',
    kind: 'update',
    tags: ['chamados'],
    description: 'Atualiza um chamado.',
    parameters: z.object({ id: z.string() }),
    execute: ({ id }) => {
      executed.push(id);
      return { ok: true };
    },
  });
  const store = createInMemoryOperatorStore();
  const usage = createInMemoryUsageStore();
  const chief = scriptedModel([{ toolCalls: [{ name: 'acionar_operador', input: { operador: 'marina', objetivo: 'Atualizar os chamados 1, 2 e 3' } }] }, { text: 'Feito.' }], 'chefe');
  const worker = scriptedModel(workerSteps, 'worker');
  const pod = createOrchestrator({ name: 'p', capabilities: [update], model: chief, workerModel: worker, operators: { store, usage } });
  const ready = store.save({ ...defaultChief('t1'), id: 'marina', name: 'Marina', role: 'N1', avatar: avatarFromSeed('marina'), capabilities: [{ tags: ['chamados'] }], restrictions: [], limits, createdBy: { type: 'user', id: 'ana' } });
  return { pod, usage, executed, ready };
}

const record = (over: Partial<UsageRecord>): UsageRecord => ({
  id: crypto.randomUUID(),
  at: new Date().toISOString(),
  tenantId: 't1',
  sessionId: 's',
  runId: crypto.randomUUID(),
  pod: 'p',
  channel: 'app',
  actor: null,
  model: 'm',
  calls: 1,
  inputTokens: 10,
  cachedInputTokens: 0,
  outputTokens: 10,
  cost: 0.01,
  operatorId: 'marina',
  ...over,
});

describe('limites por operador', () => {
  it('para depois de N ações na mesma vez e registra o uso por operador', async () => {
    const { pod, executed, ready } = setup({ actionsPerRun: 2 }, [
      { toolCalls: [{ name: 'atualizar_chamado', input: { id: '1' } }, { name: 'atualizar_chamado', input: { id: '2' } }, { name: 'atualizar_chamado', input: { id: '3' } }] },
      { toolCalls: [{ name: 'concluir_tarefa', input: { resumo: 'Atualizei 1 e 2; falta o 3.' } }] },
    ]);
    await ready;
    const run = await collect({ pod, ctx, message: 'atualize', policies });
    expect(executed).toEqual(['1', '2']);
    const third = run.events.filter((e) => e.type === 'tool.result' && e.toolName === 'atualizar_chamado').at(-1);
    expect(third).toMatchObject({ status: 'error', output: { denied: true, reason: expect.stringContaining('Limite de 2 ações') } });
    expect(run.result.modelUsage).toEqual(
      expect.arrayContaining([expect.objectContaining({ model: 'mock-provider:worker', operatorId: 'marina' }), expect.not.objectContaining({ operatorId: 'marina' })]),
    );
  });

  it('não aciona o operador que passou do limite de chamadas por minuto ou de custo em 24 h', async () => {
    const perMinute = setup({ callsPerMinute: 3 }, []);
    await perMinute.ready;
    await perMinute.usage.append([record({ calls: 3 }), record({ calls: 50, operatorId: 'outro' })]);
    const r1 = await collect({ pod: perMinute.pod, ctx, message: 'atualize', policies });
    expect(r1.events.find((e) => e.type === 'tool.result' && e.toolName === 'acionar_operador')).toMatchObject({ status: 'error' });
    expect(JSON.stringify(r1.events)).toContain('3 chamadas por minuto');

    const daily = setup({ dailyCost: 1 }, []);
    await daily.ready;
    // De ontem à noite (dentro das 24 h) conta; de dois dias atrás, não.
    await daily.usage.append([record({ cost: 0.6, at: new Date(Date.now() - 20 * 3_600_000).toISOString() }), record({ cost: 5, at: new Date(Date.now() - 50 * 3_600_000).toISOString() })]);
    const r2 = await collect({ pod: daily.pod, ctx, message: 'atualize', policies });
    expect(r2.events.find((e) => e.type === 'tool.result' && e.toolName === 'acionar_operador')).not.toMatchObject({ status: 'error' });
    const over = setup({ dailyCost: 1 }, []);
    await over.ready;
    await over.usage.append([record({ cost: 0.6, at: new Date(Date.now() - 20 * 3_600_000).toISOString() }), record({ cost: 0.5 })]);
    const r3 = await collect({ pod: over.pod, ctx, message: 'atualize', policies });
    expect(JSON.stringify(r3.events)).toContain('limite de custo das últimas 24 horas');
  });

  it('valida os limites na tela', () => {
    expect(operatorInputSchema.safeParse({ name: 'X', role: 'Y', limits: { actionsPerRun: 0 } }).success).toBe(false);
    expect(operatorInputSchema.safeParse({ name: 'X', role: 'Y', limits: { actionsPerRun: 5, callsPerMinute: 20, dailyCost: 2.5 } }).success).toBe(true);
  });
});
