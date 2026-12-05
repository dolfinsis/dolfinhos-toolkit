import { costOf, createInMemoryAdapter, createInMemorySettingsStore, createInMemoryUsageStore, createPod, defineTool, type Actor } from '@dolfinhos/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { scriptedModel } from '../../core/test/helpers.js';
import { createDolfinhos } from '../src/index.js';

const ana = { actor: { type: 'user', id: 'ana', tenantId: 't1' } as Actor, channel: 'app' };
const month = () => {
  const now = new Date();
  return { from: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString(), to: new Date(Date.now() + 86_400_000).toISOString() };
};

function setup(steps: Parameters<typeof scriptedModel>[0]) {
  const ver = defineTool({ name: 'ver', kind: 'read', description: 'v', parameters: z.object({}), execute: () => ({ ok: true }) });
  const model = scriptedModel(steps, 'barato');
  const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', operatorId: 'chefe', model, systemPrompt: 's', tools: [ver] }] });
  const usage = createInMemoryUsageStore();
  const settings = createInMemorySettingsStore();
  const dolfinhos = createDolfinhos({
    pod,
    memory: createInMemoryAdapter(),
    settings,
    usage,
    pricing: { currency: 'USD', models: { barato: { input: 1, output: 2 } } },
  });
  return { dolfinhos, model, settings };
}

describe('uso e custos', () => {
  it('registra tokens e custo por modelo em cada execução', async () => {
    const { dolfinhos } = setup([{ toolCalls: [{ name: 'ver', input: {} }] }, { text: 'Pronto.' }]);
    await dolfinhos.chat({ ctx: ana, message: 'veja' });
    const summary = await dolfinhos.usage.summary({ tenantId: 't1', ...month() });
    // Duas chamadas ao modelo, 10 de entrada e 5 de saída cada (o modelo falso).
    expect(summary.total).toMatchObject({ runs: 1, calls: 2, inputTokens: 20, outputTokens: 10, unpricedCalls: 0 });
    expect(summary.total.cost).toBeCloseTo((20 * 1 + 10 * 2) / 1_000_000);
    expect(summary.byModel[0]!.model).toContain('barato');
    expect(summary.byChannel[0]).toMatchObject({ channel: 'app', calls: 2 });
    expect(summary.currency).toBe('USD');
    expect((await dolfinhos.usage.summary({ tenantId: 't2', ...month() })).total.calls).toBe(0);
    // O uso fica com o operador que fez as chamadas (limites por operador).
    expect((await dolfinhos.usage.summary({ tenantId: 't1', operatorId: 'chefe', ...month() })).total.calls).toBe(2);
    expect((await dolfinhos.usage.summary({ tenantId: 't1', operatorId: 'outro', ...month() })).total.calls).toBe(0);
  });

  it('com o limite do mês atingido, a execução para antes de chamar o modelo', async () => {
    const { dolfinhos, model, settings } = setup([{ text: 'um' }, { text: 'dois' }]);
    await dolfinhos.chat({ ctx: ana, message: 'oi' });
    await dolfinhos.settings.set('t1', { rules: [], budget: { monthly: 0.00001 } });
    const blocked = await dolfinhos.chat({ ctx: ana, message: 'de novo' });
    expect(blocked.error?.code).toBe('budget_exceeded');
    expect(model.doStreamCalls).toHaveLength(1);
    expect((await settings.get('t1'))?.budget).toEqual({ monthly: 0.00001 });
    // Outra empresa segue normal.
    const other = await dolfinhos.chat({ ctx: { ...ana, actor: { ...ana.actor, tenantId: 't2' } }, message: 'oi' });
    expect(other.status).toBe('completed');
  });

  it('modelo fora da tabela usa o preço padrão (o limite não fica aberto) e avisa uma vez sem ele', async () => {
    const model = scriptedModel([{ text: 'a' }, { text: 'b' }], 'novo-modelo');
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model, systemPrompt: 's' }] });
    const errors: unknown[] = [];
    const withFallback = createDolfinhos({ pod, memory: createInMemoryAdapter(), usage: createInMemoryUsageStore(), pricing: { currency: 'USD', models: {}, fallback: { input: 1_000_000, output: 0 } } });
    await withFallback.chat({ ctx: ana, message: 'oi' });
    expect((await withFallback.usage.summary({ tenantId: 't1', ...month() })).total).toMatchObject({ cost: 10, unpricedCalls: 0 });

    const without = createDolfinhos({ pod, memory: createInMemoryAdapter(), usage: createInMemoryUsageStore(), pricing: { currency: 'USD', models: {} }, onError: (e) => errors.push(e) });
    await without.chat({ ctx: ana, message: 'oi' });
    await without.chat({ ctx: ana, message: 'de novo' });
    expect(errors.map(String).filter((e) => e.includes('não tem preço'))).toHaveLength(1);
  });

  it('cache paga o preço de cache; sem preço, o custo fica nulo', () => {
    expect(costOf({ input: 2, output: 4, cachedInput: 0.5 }, { inputTokens: 1_000_000, cachedInputTokens: 400_000, outputTokens: 0 })).toBeCloseTo(1.2 + 0.2);
    expect(costOf(undefined, { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 })).toBeNull();
  });
});
