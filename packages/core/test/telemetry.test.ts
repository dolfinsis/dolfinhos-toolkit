import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createPod, defineTool, withSpan } from '../src/index.js';
import { collect, scriptedModel } from './helpers.js';
import { fakeTracer } from './telemetry-helpers.js';

const ctx = { actor: { type: 'user' as const, id: 'ana', tenantId: 't1' }, channel: 'app' };

describe('OpenTelemetry', () => {
  it('um span por chamada de ferramenta, filho da execução, com o que a ferramenta mediu dentro dele', async () => {
    const { tracer, spans } = fakeTracer();
    const ler = defineTool({
      name: 'ler_pedido',
      kind: 'read',
      description: 'Lê',
      parameters: z.object({ id: z.string() }),
      execute: () => tracer.startActiveSpan('db.query', {}, (span) => (span.end(), { ok: true })),
    });
    const quebrar = defineTool({ name: 'quebrar', kind: 'read', description: 'Falha', parameters: z.object({}), execute: () => Promise.reject(new Error('banco fora do ar')) });
    const excluir = defineTool({ name: 'excluir_pedido', kind: 'delete', description: 'Exclui', parameters: z.object({ id: z.string() }), execute: () => ({ ok: true }) });
    const model = scriptedModel([
      { toolCalls: [{ name: 'ler_pedido', input: { id: '1' } }, { name: 'quebrar', input: {} }, { name: 'ler_pedido', input: {} }] },
      { toolCalls: [{ name: 'excluir_pedido', input: { id: '1' } }] },
    ]);
    const pod = createPod({ name: 'p', entryAgentId: 'a', capabilities: [ler, quebrar, excluir], agents: [{ id: 'a', name: 'A', model, systemPrompt: 's', capabilities: { names: ['ler_pedido', 'quebrar', 'excluir_pedido'] } }] });

    const run = await withSpan(tracer, 'invoke_agent p', {}, () => collect({ pod, ctx, message: 'exclua o pedido 1', tracer }));
    expect(run.result.status).toBe('awaiting_approval');

    const tools = spans.filter((s) => s.name.startsWith('execute_tool'));
    expect(tools.map((s) => [s.name, s.parent, s.attributes['dolfinhos.tool.status'], s.ended])).toEqual([
      ['execute_tool ler_pedido', 'invoke_agent p', 'success', true],
      ['execute_tool quebrar', 'invoke_agent p', undefined, true],
      ['execute_tool ler_pedido', 'invoke_agent p', 'error', true],
      ['execute_tool excluir_pedido', 'invoke_agent p', 'awaiting_approval', true],
    ]);
    expect(tools[0]!.attributes).toMatchObject({ 'gen_ai.tool.name': 'ler_pedido', 'dolfinhos.tool.decision': 'auto' });
    expect(tools[1]!.status).toMatchObject({ code: 2, message: 'banco fora do ar' });
    expect(spans.find((s) => s.name === 'db.query')).toMatchObject({ parent: 'execute_tool ler_pedido', ended: true });
    expect(spans.find((s) => s.name === 'invoke_agent p')).toMatchObject({ parent: null, ended: true });
  });

  it('sem tracer não mede nada', async () => {
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model: scriptedModel([{ text: 'oi' }]), systemPrompt: 's' }] });
    expect((await collect({ pod, ctx, message: 'oi' })).result.status).toBe('completed');
  });
});
