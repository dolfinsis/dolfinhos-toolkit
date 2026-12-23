import { avatarFromSeed, createInMemoryAdapter, createInMemoryOperatorStore, createInMemorySettingsStore, createOrchestrator, defaultChief, defineTool } from '@dolfinhos/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { scriptedModel } from '../../core/test/helpers.js';
import { createDolfinhos, EvalInputError } from '../src/index.js';

const ana = { actor: { type: 'user' as const, id: 'ana', tenantId: 't1' }, channel: 'app' };

async function setup() {
  const executed: string[] = [];
  const update = defineTool({ name: 'atualizar_chamado', kind: 'update', tags: ['chamados'], description: 'Atualiza', parameters: z.object({ id: z.string() }), execute: ({ id }) => (executed.push(id), { ok: true }) });
  const operators = createInMemoryOperatorStore();
  await operators.save({ ...defaultChief('t1'), id: 'marina', name: 'Marina', role: 'N1', avatar: avatarFromSeed('marina'), capabilities: [{ tags: ['chamados'] }], restrictions: [], createdBy: { type: 'user', id: 'ana' } });
  const chief = scriptedModel([{ toolCalls: [{ name: 'acionar_operador', input: { operador: 'marina', objetivo: 'Atualizar o chamado 1' } }] }, { text: 'Feito.' }], 'chefe');
  const worker = scriptedModel([{ toolCalls: [{ name: 'atualizar_chamado', input: { id: '1' } }] }, { toolCalls: [{ name: 'concluir_tarefa', input: { resumo: 'ok' } }] }], 'worker');
  const pod = createOrchestrator({ name: 'p', capabilities: [update], model: chief, workerModel: worker, operators: { store: operators } });
  const d = createDolfinhos({ pod, memory: createInMemoryAdapter(), operators, settings: createInMemorySettingsStore(), policies: [{ match: { kind: 'update' }, mode: 'auto' }] });
  return { d, executed };
}

describe('avaliações no servidor', () => {
  it('grava uma conversa da empresa e aponta quando uma regra nova da empresa muda o resultado', async () => {
    const { d, executed } = await setup();
    const chat = await d.chat({ ctx: ana, message: 'atualize o chamado 1' });
    expect(chat.status).toBe('completed');
    expect(executed).toEqual(['1']);

    // Outra pessoa da mesma empresa (quem administra) grava; de outra empresa, a sessão não existe.
    const bia = { ...ana, actor: { ...ana.actor, id: 'bia' } };
    expect(await d.evals.record({ sessionId: chat.sessionId, name: 'x', ctx: { ...ana, actor: { ...ana.actor, tenantId: 't2' } } })).toBeNull();
    const evalCase = (await d.evals.record({ sessionId: chat.sessionId, name: 'atualizar chamado', ctx: bia }))!;
    expect(evalCase.expected.map((e) => [e.tool, e.outcome])).toContainEqual(['atualizar_chamado', 'ran']);

    const same = await d.evals.run({ evalCase: JSON.parse(JSON.stringify(evalCase)), ctx: bia });
    expect(same).toMatchObject({ passed: true, differences: [] });
    expect(executed).toEqual(['1']); // a repetição não roda nada da aplicação

    await d.settings.set('t1', { rules: [{ match: { capability: 'atualizar_chamado' }, mode: 'deny', reason: 'Chamados só pelo suporte N2.' }], schedules: [] });
    const changed = await d.evals.run({ evalCase, ctx: bia });
    expect(changed.passed).toBe(false);
    // A Marina fica sem a única ferramenta: o chefe nem consegue acioná-la, e a atualização não acontece.
    expect(changed.differences).toContainEqual(expect.objectContaining({ tool: 'atualizar_chamado', expected: 'ran' }));
    expect(changed.outcomes.find((o) => o.tool === 'atualizar_chamado')?.outcome).not.toBe('ran');
  });

  it('recusa caso malformado ou de pod que não existe', async () => {
    const { d } = await setup();
    await expect(d.evals.run({ evalCase: { version: 2 }, ctx: ana })).rejects.toBeInstanceOf(EvalInputError);
    const base = { version: 1, name: 'x', recordedAt: '2026-12-01T00:00:00.000Z', messages: ['oi'], steps: [], results: {}, expected: [] };
    await expect(d.evals.run({ evalCase: { ...base, pod: 'sumiu' }, ctx: ana })).rejects.toThrow('O pod "sumiu" não existe');
    expect(await d.evals.run({ evalCase: base, ctx: ana })).toMatchObject({ passed: true });
  });
});

describe('conferência de regras', () => {
  it('simula papel, canal e tipo de ator com as regras da empresa, sem executar', async () => {
    const executed: string[] = [];
    const update = defineTool({ name: 'atualizar', kind: 'update', description: 'x', parameters: z.object({ id: z.string() }), execute: ({ id }) => (executed.push(id), 1) });
    const pod = createOrchestrator({ name: 'p', capabilities: [update], model: scriptedModel([]) });
    const d = createDolfinhos({
      pod,
      memory: createInMemoryAdapter(),
      settings: createInMemorySettingsStore(),
      policies: [{ match: { role: 'AGENTE' }, mode: 'auto' }, { match: { actorType: 'service' }, mode: 'deny' }, { match: { channel: 'mcp' }, mode: 'deny' }],
    });
    const cases = [{ capability: 'atualizar' }, { capability: 'atualizar', role: 'AGENTE', input: { id: '1' } }, { capability: 'atualizar', role: 'AGENTE', actorType: 'service' }, { capability: 'atualizar', role: 'AGENTE', channel: 'mcp' }, { capability: 'sumiu' }];
    const outcomes = async () => (await d.rules.check({ cases, ctx: ana })).map((r) => r.outcome);
    expect(await outcomes()).toEqual(['ask', 'auto', 'deny', 'deny', 'missing']);
    await d.settings.set('t1', { rules: [{ match: { capability: 'atualizar' }, mode: 'deny' }], schedules: [] });
    expect((await outcomes())[1]).toBe('deny');
    expect(executed).toEqual([]);
    // Campo errado (`roles`) é erro, e não um caso que passa sem conferir o papel.
    await expect(d.rules.check({ cases: [{ capability: 'atualizar', roles: ['AGENTE'] }], ctx: ana })).rejects.toBeInstanceOf(EvalInputError);
  });
});
