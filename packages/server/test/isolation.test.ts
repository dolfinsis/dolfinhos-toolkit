import {
  createInMemoryAdapter,
  createInMemoryFactStore,
  createInMemoryJobQueue,
  createInMemoryMemoryItemStore,
  createPod,
  defineTool,
  rememberTool,
  type Actor,
} from '@dolfinhos/core';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { scriptedModel } from '../../core/test/helpers.js';
import { createDolfinhos } from '../src/index.js';

type Ctx = { actor: Actor; channel: string; tenantId?: string | null; empresa?: string };
type Steps = Parameters<typeof scriptedModel>[0];
const podOf = (steps: Steps, tools: any[] = []) => createPod<Ctx>({ name: 'app', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model: scriptedModel(steps), systemPrompt: 's', tools }] });
const service = ({ tenantId, actor, channel }: { tenantId: string | null; actor: Actor; channel: string }) => ({ actor: { ...actor, tenantId }, channel, tenantId });

describe('isolamento entre empresas', () => {
  it('com `owner` próprio, as ferramentas de memória gravam na empresa certa, no chat e no MCP', async () => {
    const facts = createInMemoryFactStore();
    const lembrar = rememberTool<Ctx>({ store: facts, subjects: () => ({ eu: { type: 'user', id: '1' } }) });
    const input = { sobre: 'eu', fato: 'Prefere boleto' };
    const d = createDolfinhos<Ctx>({
      pod: podOf([{ toolCalls: [{ name: 'lembrar', input }] }, { text: 'ok' }], [lembrar]),
      memory: createInMemoryAdapter(),
      facts,
      policies: [{ mode: 'auto' }],
      owner: (ctx) => ({ tenantId: ctx.empresa!, userId: ctx.actor.id }),
      mcp: true,
    });
    await d.chat({ ctx: { actor: { type: 'user', id: '1' }, channel: 'app', empresa: 'a' }, message: 'oi' });
    await d.mcp!.callTool({ name: 'lembrar', arguments: input, ctx: { actor: { type: 'user', id: '1' }, channel: 'mcp', empresa: 'b' } });
    const of = async (tenantId: string | null) => (await facts.list({ tenantId, subject: { type: 'user', id: '1' } })).length;
    expect([await of('a'), await of('b'), await of(null)]).toEqual([1, 1, 0]);
  });

  it('restrição da memória com bloqueio vale também no MCP', async () => {
    const execute = vi.fn(() => 'ok');
    const memoryItems = createInMemoryMemoryItemStore();
    const d = createDolfinhos<Ctx>({
      pod: podOf([], [defineTool({ name: 'dar_desconto', kind: 'update', description: 'x', parameters: z.object({}), execute })]),
      memory: createInMemoryAdapter(),
      memoryItems,
      policies: [{ mode: 'auto' }],
      mcp: true,
    });
    await d.memoryItems.save('t1', { kind: 'restriction', title: 'Sem desconto', text: 'Nunca dar desconto.', deny: { capability: 'dar_desconto' } });
    const call = (tenantId: string) => d.mcp!.callTool({ name: 'dar_desconto', arguments: {}, ctx: { actor: { type: 'user', id: '1', tenantId }, channel: 'mcp', tenantId } });
    expect((await call('t1')).isError).toBe(true);
    expect(execute).not.toHaveBeenCalled();
    expect((await call('t2')).isError).toBeUndefined();
  });

  it('contatos com identificador longo não dividem conversa, e o pedido deles pode ser aprovado', async () => {
    const model = scriptedModel([{ text: 'Oi A' }, { text: 'Oi B' }, { toolCalls: [{ name: 'pedir', input: {} }] }, { text: 'Feito' }]);
    const pod = createPod<Ctx>({
      name: 'app',
      entryAgentId: 'a',
      agents: [{ id: 'a', name: 'A', model, systemPrompt: 's', tools: [defineTool({ name: 'pedir', kind: 'action', requiresApproval: true, description: 'x', parameters: z.object({}), execute: () => 'ok' })] }],
    });
    const queue = createInMemoryJobQueue();
    const d = createDolfinhos<Ctx>({ pod, pods: { bot: pod }, memory: createInMemoryAdapter(), queue, serviceContext: service, inbound: { pod: 'bot', reply: async () => {} } });
    const from = (end: string) => `${'x'.repeat(150)}${end}`;
    for (const [id, end] of [['1', 'A'], ['2', 'B']] as const) {
      await d.inbound.receive({ tenantId: 't1', channel: 'teams', message: { id, from: from(end), text: `segredo de ${end}` } });
      await d.runJobs();
    }
    expect(JSON.stringify(model.doStreamCalls[1]!.prompt)).not.toContain('segredo de A');

    await d.inbound.receive({ tenantId: 't1', channel: 'teams', message: { id: '3', from: from('B'), text: 'pede' } });
    await d.runJobs();
    const [pending] = await d.approvals.list({ tenantId: 't1' });
    const done = await d.approvals.decide({ tenantId: 't1', sessionId: pending!.sessionId, executionId: pending!.pendingApproval.executionId, approved: true, decidedBy: { type: 'user', id: 'ana' } });
    expect(done).toMatchObject({ status: 'completed', text: 'Feito' });
  });

  it('chave da fila de uma empresa não derruba o trabalho de outra', async () => {
    const pod = podOf([]);
    const d = createDolfinhos<Ctx>({ pod, memory: createInMemoryAdapter(), queue: createInMemoryJobQueue(), serviceContext: service });
    const chat = (tenantId: string, key: string) => d.enqueueChat({ tenantId, key, actor: { type: 'service', id: 'bot' }, channel: 'bot', message: 'oi', sessionKey: `${tenantId}/${key}` });
    expect((await chat('a', 'b:c')).created).toBe(true);
    expect((await chat('a:b', 'c')).created).toBe(true);
  });

  it('serviceContext que devolve outra empresa (ou nenhuma) não roda', async () => {
    for (const tenantId of ['t2', undefined]) {
      const model = scriptedModel([{ text: 'ok' }]);
      const pod = createPod<Ctx>({ name: 'app', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model, systemPrompt: 's' }] });
      const errors: unknown[] = [];
      const d = createDolfinhos<Ctx>({
        pod,
        memory: createInMemoryAdapter(),
        events: { teste: { description: 'x' } },
        triggers: [{ id: 'g', event: 'teste', instruction: () => 'faça' }],
        serviceContext: ({ channel }) => ({ actor: { type: 'service', id: 'bot' }, channel, ...(tenantId ? { tenantId } : {}) }),
        onError: (e) => errors.push(e),
      });
      const [result] = await d.emit('teste', { tenantId: 't1', payload: {} });
      expect(result!.status).toBe('failed');
      expect(model.doStreamCalls).toHaveLength(0);
      expect(String(errors[0])).toContain('serviceContext');
    }
  });
});
