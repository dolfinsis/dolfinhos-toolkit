import { avatarFromSeed, createInMemoryAdapter, createInMemoryOperatorStore, createOrchestrator, defaultChief, defineTool } from '@dolfinhos/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { scriptedModel } from '../../core/test/helpers.js';
import { fakeTracer } from '../../core/test/telemetry-helpers.js';
import { createDolfinhos } from '../src/index.js';

describe('OpenTelemetry no servidor', () => {
  it('a execução abre um span com empresa, origem e tokens; a ação do operador fica dentro dele', async () => {
    const { tracer, spans } = fakeTracer();
    const update = defineTool({ name: 'atualizar_chamado', kind: 'update', tags: ['chamados'], description: 'Atualiza', parameters: z.object({ id: z.string() }), execute: () => ({ ok: true }) });
    const operators = createInMemoryOperatorStore();
    await operators.save({ ...defaultChief('t1'), id: 'marina', name: 'Marina', role: 'N1', avatar: avatarFromSeed('marina'), capabilities: [{ tags: ['chamados'] }], restrictions: [], createdBy: { type: 'user', id: 'ana' } });
    const chief = scriptedModel([{ toolCalls: [{ name: 'acionar_operador', input: { operador: 'marina', objetivo: 'Atualizar o chamado 1' } }] }, { text: 'Feito.' }], 'chefe');
    const worker = scriptedModel([{ toolCalls: [{ name: 'atualizar_chamado', input: { id: '1' } }] }, { toolCalls: [{ name: 'concluir_tarefa', input: { resumo: 'ok' } }] }], 'worker');
    const pod = createOrchestrator({ name: 'p', capabilities: [update], model: chief, workerModel: worker, operators: { store: operators } });
    const d = createDolfinhos({ pod, memory: createInMemoryAdapter(), operators, tracer, policies: [{ match: { kind: 'update' }, mode: 'auto' }] });

    const result = await d.chat({ ctx: { actor: { type: 'user', id: 'ana', tenantId: 't1' }, channel: 'app' }, message: 'atualize o chamado 1' });
    expect(result.status).toBe('completed');

    const run = spans.find((s) => s.name === 'invoke_agent app')!;
    expect(run).toMatchObject({ parent: null, ended: true, attributes: { 'dolfinhos.tenant.id': 't1', 'dolfinhos.run.source': 'chat', 'dolfinhos.run.status': 'completed' } });
    expect(run.attributes['gen_ai.usage.input_tokens']).toBeGreaterThan(0);
    const action = spans.find((s) => s.name === 'execute_tool atualizar_chamado')!;
    expect(action).toMatchObject({ parent: 'invoke_agent app', ended: true, attributes: { 'dolfinhos.operator.id': 'marina', 'dolfinhos.tool.decision': 'auto', 'dolfinhos.tool.status': 'success' } });
    // Nada da entrada ou da saída vai para o trace.
    expect(JSON.stringify(spans)).not.toContain('"id":"1"');
  });
});
