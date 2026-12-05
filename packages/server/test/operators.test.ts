import {
  avatarFromSeed,
  createInMemoryAdapter,
  createInMemoryAuditStore,
  createInMemoryOperatorStore,
  createInMemoryTaskStore,
  createInMemoryUsageStore,
  createOrchestrator,
  createPod,
  defaultChief,
  defineTool,
  OperatorConflictError,
} from '@dolfinhos/core';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { scriptedModel } from '../../core/test/helpers.js';
import { createDolfinhos, SettingsValidationError } from '../src/index.js';

function setup() {
  const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model: scriptedModel([]), systemPrompt: 's' }] });
  return createDolfinhos({ pod, memory: createInMemoryAdapter(), operators: createInMemoryOperatorStore() });
}

describe('operadores pelo cliente', () => {
  it('a lista começa com o chefe; criar gera id, rosto e autor', async () => {
    const d = setup();
    expect((await d.operators.list('t1')).map((o) => o.id)).toEqual(['chefe']);
    const marina = await d.operators.save('t1', { name: 'Marina', role: 'Atendimento N1', capabilities: [{ tags: ['chamados'] }] }, 'ana');
    expect(marina).toMatchObject({ id: 'marina', status: 'active', createdBy: { type: 'user', id: 'ana' }, version: 1 });
    expect(marina.avatar.color).toMatch(/^#/);
    // Mesmo nome não sobrescreve.
    expect((await d.operators.save('t1', { name: 'Marina', role: 'N2' }, 'ana')).id).toBe('marina-2');
    // Outra empresa não vê.
    expect((await d.operators.list('t2')).map((o) => o.id)).toEqual(['chefe']);
  });

  it('edita com versão, guarda o autor original e protege o chefe', async () => {
    const d = setup();
    const marina = await d.operators.save('t1', { name: 'Marina', role: 'N1' }, 'ana');
    const edited = await d.operators.save('t1', { id: 'marina', version: 1, name: 'Marina', role: 'N2', status: 'paused' }, 'bia');
    expect(edited).toMatchObject({ role: 'N2', status: 'paused', version: 2, updatedBy: 'bia', createdBy: { id: 'ana' }, avatar: marina.avatar });
    await expect(d.operators.save('t1', { id: 'marina', version: 1, name: 'x', role: 'y' })).rejects.toBeInstanceOf(OperatorConflictError);

    await expect(d.operators.save('t1', { id: 'chefe', version: 1, name: 'Dolfo', role: 'Chefe', status: 'paused' })).rejects.toBeInstanceOf(SettingsValidationError);
    expect(await d.operators.save('t1', { id: 'chefe', version: 1, name: 'Dolfo', role: 'Chefe' })).toMatchObject({ name: 'Dolfo', status: 'active' });
    await expect(d.operators.save('t1', { id: 'chefe', name: 'Outro', role: 'x' })).rejects.toBeInstanceOf(SettingsValidationError);
    await expect(d.operators.save('t1', { id: 'fantasma', version: 1, name: 'x', role: 'y' })).rejects.toBeInstanceOf(SettingsValidationError);
    await expect(d.operators.save('t1', { name: '', role: 'y' })).rejects.toBeInstanceOf(SettingsValidationError);
  });

  it('painel soma ações, decisões, custo e tarefas de cada operador', async () => {
    const update = defineTool({ name: 'atualizar_chamado', kind: 'update', tags: ['chamados'], description: 'Atualiza', parameters: z.object({ id: z.string() }), execute: () => ({ ok: true }) });
    const operators = createInMemoryOperatorStore();
    const usage = createInMemoryUsageStore();
    const board = createInMemoryTaskStore();
    await operators.save({ ...defaultChief('t1'), id: 'marina', name: 'Marina', role: 'N1', avatar: avatarFromSeed('marina'), capabilities: [{ tags: ['chamados'] }], restrictions: [], createdBy: { type: 'user', id: 'ana' } });
    const chief = scriptedModel([{ toolCalls: [{ name: 'acionar_operador', input: { operador: 'marina', objetivo: 'Atualizar os chamados 1 e 2' } }] }, { text: 'Feito.' }], 'chefe');
    const worker = scriptedModel(
      [
        { toolCalls: [{ name: 'atualizar_chamado', input: { id: '1' } }] },
        { toolCalls: [{ name: 'atualizar_chamado', input: { id: '2' } }] },
        { toolCalls: [{ name: 'concluir_tarefa', input: { resumo: 'Atualizei o 1; o 2 foi recusado.' } }] },
      ],
      'worker',
    );
    const pod = createOrchestrator({ name: 'p', capabilities: [update], model: chief, workerModel: worker, operators: { store: operators, usage } });
    const d = createDolfinhos({ pod, memory: createInMemoryAdapter(), operators, usage, board, audit: createInMemoryAuditStore(), pricing: { currency: 'USD', models: {}, fallback: { input: 1, output: 1 } } });
    const ctx = { actor: { type: 'user' as const, id: 'ana', tenantId: 't1' }, channel: 'app' };

    const first = await d.chat({ ctx, message: 'atualize os chamados' });
    const second = await d.approve({ ctx, sessionId: first.sessionId, executionId: first.pendingApproval!.executionId, approved: true });
    await d.approve({ ctx, sessionId: first.sessionId, executionId: second.pendingApproval!.executionId, approved: false });
    const task = await board.create({ tenantId: 't1', title: 'Fechar chamado 1', assignee: { type: 'operator', id: 'marina' } });
    await board.update('t1', task.id, { status: 'done' });

    const range = { tenantId: 't1', from: new Date(Date.now() - 3_600_000).toISOString(), to: new Date(Date.now() + 60_000).toISOString() };
    const { currency, operators: stats } = await d.operators.stats(range);
    expect(currency).toBe('USD');
    const marina = stats.find((s) => s.operatorId === 'marina')!;
    expect(marina).toMatchObject({ name: 'Marina', actions: 2, approved: 1, rejected: 1, errors: 0, tasksDone: 1 });
    expect(marina.usage.calls).toBeGreaterThan(0);
    expect(marina.usage.cost).toBeGreaterThan(0);
    expect(marina.avgTaskMs).toBeGreaterThanOrEqual(0);
    // Outra empresa não vê nada da Marina.
    expect((await d.operators.stats({ ...range, tenantId: 't2' })).operators.map((s) => s.operatorId)).toEqual(['chefe']);
  });
});
