import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AVATAR_COLORS,
  avatarContrast,
  avatarFromSeed,
  CHIEF_OPERATOR_ID,
  createInMemoryOperatorStore,
  createOrchestrator,
  defaultChief,
  defineTool,
  ensureChief,
  OperatorConflictError,
  operatorIdFrom,
  operatorInputSchema,
  toSessionSnapshot,
} from '../src/index.js';
import { collect, scriptedModel } from './helpers.js';

const ctx = { actor: { type: 'user' as const, id: 'ana', tenantId: 't1', roles: ['ADMIN'] }, channel: 'app' };

function catalog(executed: string[]) {
  const t = (name: string, kind: 'read' | 'update' | 'delete', tags: string[]) =>
    defineTool({
      name,
      title: name,
      kind,
      tags,
      description: `${name} no sistema.`,
      parameters: z.object({ id: z.string() }),
      execute: (input) => {
        executed.push(`${name}:${input.id}`);
        return { ok: true };
      },
    });
  return [t('ver_chamado', 'read', ['chamados']), t('atualizar_chamado', 'update', ['chamados']), t('excluir_chamado', 'delete', ['chamados']), t('ver_fatura', 'read', ['financeiro'])];
}

const operator = (id: string, overrides: Record<string, unknown> = {}) => ({
  ...defaultChief('t1'),
  id,
  name: 'Marina',
  role: 'Atendimento N1',
  description: 'Chamados de clientes.',
  avatar: avatarFromSeed(id),
  capabilities: [{ tags: ['chamados'] }],
  restrictions: ['Nunca prometa prazo de entrega.'],
  createdBy: { type: 'user' as const, id: 'ana' },
  ...overrides,
});

describe('registro de operadores', () => {
  it('cria, recusa id repetido e edição com versão velha', async () => {
    const store = createInMemoryOperatorStore();
    const first = await store.save(operator('marina'));
    expect(first.version).toBe(1);
    await expect(store.save(operator('marina'))).rejects.toBeInstanceOf(OperatorConflictError);
    const edited = await store.save({ ...first, role: 'Atendimento N2' }, 1);
    expect(edited).toMatchObject({ version: 2, role: 'Atendimento N2', createdAt: first.createdAt });
    await expect(store.save({ ...first, role: 'x' }, 1)).rejects.toBeInstanceOf(OperatorConflictError);
    // Empresas não se misturam.
    expect(await store.get('t2', 'marina')).toBeNull();
    expect(await store.list('t2')).toEqual([]);
  });

  it('o chefe é criado uma vez por empresa', async () => {
    const store = createInMemoryOperatorStore();
    const [a, b] = await Promise.all([ensureChief(store, 't1'), ensureChief(store, 't1')]);
    expect(a.id).toBe(CHIEF_OPERATOR_ID);
    expect(b.version).toBe(1);
    expect(await store.list('t1')).toHaveLength(1);
  });

  it('o mesmo texto dá sempre o mesmo rosto; ids legíveis', () => {
    expect(avatarFromSeed('marina')).toEqual(avatarFromSeed('marina'));
    expect(operatorIdFrom('Marina Atendimento Nº 1!')).toBe('marina-atendimento-n-1');
    expect(operatorIdFrom('***')).toBe('operador');
  });

  it('valida a entrada da tela: seletor vazio daria todas as ações', () => {
    expect(operatorInputSchema.safeParse({ name: 'X', role: 'Y', capabilities: [{}] }).success).toBe(false);
    expect(operatorInputSchema.safeParse({ name: 'X', role: 'Y', avatar: { shape: 'square', color: 'azul' } }).success).toBe(false);
    // Cor clara demais some no fundo branco.
    expect(operatorInputSchema.safeParse({ name: 'X', role: 'Y', avatar: { shape: 'square', color: '#facc15' } }).success).toBe(false);
    expect(operatorInputSchema.safeParse({ name: 'X', role: 'Y', avatar: { shape: 'pebble', color: '#0f766e' } }).success).toBe(true);
    for (const color of AVATAR_COLORS) expect(avatarContrast(color)).toBeGreaterThanOrEqual(3);
    expect(operatorInputSchema.parse({ name: 'X', role: 'Y' })).toMatchObject({ capabilities: [], restrictions: [] });
  });
});

describe('orquestrador com operadores', () => {
  it('o chefe conhece a equipe e aciona o operador só com as ações que a política deixa', async () => {
    const executed: string[] = [];
    const store = createInMemoryOperatorStore();
    await store.save(operator('marina'));
    await store.save(operator('pausado', { name: 'Pausado', status: 'paused' }));
    await store.save({ ...(await ensureChief(store, 't1')), name: 'Dolfo', restrictions: ['Nunca fale de preço.'] }, 1);

    const chiefModel = scriptedModel(
      [
        { toolCalls: [{ name: 'acionar_operador', input: { operador: 'pausado', objetivo: 'Atualizar o chamado 7' } }] },
        { toolCalls: [{ name: 'acionar_operador', input: { operador: 'marina', objetivo: 'Atualizar o chamado 7' } }] },
        { text: 'Feito.' },
      ],
      'chefe',
    );
    const workerModel = scriptedModel(
      [{ toolCalls: [{ name: 'atualizar_chamado', input: { id: '7' } }] }, { toolCalls: [{ name: 'concluir_tarefa', input: { resumo: 'Chamado 7 atualizado.' } }] }],
      'worker',
    );
    const pod = createOrchestrator({ name: 'p', capabilities: catalog(executed), model: chiefModel, workerModel, operators: { store } });
    // Exclusão negada para este contexto: o operador nem recebe a ação.
    const policies = [[{ match: { kind: 'delete' as const }, mode: 'deny' as const }]];

    const r1 = await collect({ pod, ctx, message: 'atualize o chamado 7', policies });
    const prompt = JSON.stringify(chiefModel.doStreamCalls[0]!.prompt[0]);
    expect(prompt).toContain('Seu nome é Dolfo (Operador-chefe)');
    expect(prompt).toContain('Nunca fale de preço.');
    expect(prompt).toContain('- marina: Marina, Atendimento N1. Chamados de clientes.');
    expect(prompt).not.toContain('pausado:');
    expect(r1.events[0]).toMatchObject({ type: 'agent.active', operatorId: CHIEF_OPERATOR_ID });

    // Operador pausado: erro devolvido ao modelo, que tenta o certo.
    const paused = r1.events.find((e) => e.type === 'tool.result' && e.toolName === 'acionar_operador');
    expect(paused).toMatchObject({ status: 'error' });
    expect(r1.events.find((e) => e.type === 'agent.active' && e.agentId === 'especialista-1')).toMatchObject({ agentName: 'Marina', operatorId: 'marina' });
    expect(workerModel.doStreamCalls[0]!.tools!.map((t) => t.name).sort()).toEqual(['atualizar_chamado', 'concluir_tarefa', 'ver_chamado']);
    const workerPrompt = JSON.stringify(workerModel.doStreamCalls[0]!.prompt[0]);
    expect(workerPrompt).toContain('operador da equipe');
    expect(workerPrompt).toContain('Nunca prometa prazo de entrega.');

    // A atualização ainda pergunta (padrão do toolkit): o operador não ganha passe livre.
    expect(r1.result.status).toBe('awaiting_approval');
    const r2 = await collect({ pod, ctx, ...r1.result, approval: { executionId: r1.result.pending!.executionId, approved: true }, policies });
    expect(executed).toEqual(['atualizar_chamado:7']);
    expect(r2.result).toMatchObject({ status: 'completed', activeAgentId: 'orquestrador' });

    // A sessão recarregada ainda sabe qual operador estava ativo.
    expect(toSessionSnapshot({ id: 's', ...r1.result }, pod).activeAgent).toMatchObject({ id: 'especialista-1', operatorId: 'marina' });
  });

  it('propõe um operador que fica inativo até alguém ativar', async () => {
    const store = createInMemoryOperatorStore();
    const model = scriptedModel([
      {
        toolCalls: [
          {
            name: 'propor_operador',
            input: { nome: 'Cobrança', funcao: 'Cobrança', descricao: 'Faturas vencidas.', etiquetas: ['financeiro'], motivo: 'Pedidos de segunda via toda semana.' },
          },
        ],
      },
      { text: 'Propus.' },
    ]);
    const pod = createOrchestrator({ name: 'p', capabilities: catalog([]), model, operators: { store } });
    await collect({ pod, ctx, message: 'precisamos de alguém para cobrança' });
    const proposed = await store.get('t1', 'cobranca');
    expect(proposed).toMatchObject({ status: 'proposed', capabilities: [{ tags: ['financeiro'] }], createdBy: { type: 'operator', id: CHIEF_OPERATOR_ID } });
    // Proposto não aparece na equipe nem pode ser acionado.
    const next = scriptedModel([{ toolCalls: [{ name: 'acionar_operador', input: { operador: 'cobranca', objetivo: 'cobrar a fatura 3' } }] }, { text: 'ok' }]);
    const r = await collect({ pod: createOrchestrator({ name: 'p', capabilities: catalog([]), model: next, operators: { store } }), ctx, message: 'cobre' });
    expect(r.events.find((e) => e.type === 'tool.result')).toMatchObject({ status: 'error' });
  });
});
