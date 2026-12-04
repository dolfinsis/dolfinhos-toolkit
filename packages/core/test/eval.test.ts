import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  avatarFromSeed,
  createInMemoryOperatorStore,
  createOrchestrator,
  defaultChief,
  defineTool,
  drainRun,
  recordEval,
  runEval,
  type DolfinhosTool,
  type PolicyRule,
  type RunResult,
} from '../src/index.js';
import { runPod } from '../src/run.js';
import { scriptedModel } from './helpers.js';

type Ctx = { actor: { type: 'user'; id: string; tenantId: string }; channel: string };
const ctx: Ctx = { actor: { type: 'user', id: 'ana', tenantId: 't1' }, channel: 'app' };

function tools(executed: string[], schema: z.ZodObject = z.object({ id: z.string() })) {
  return [
    defineTool({ name: 'ver_pedido', kind: 'read', tags: ['pedidos'], description: 'Lê', parameters: z.object({ id: z.string() }), execute: ({ id }) => (executed.push(`ver:${id}`), { id, status: 'pago' }) }),
    defineTool({ name: 'cancelar_pedido', kind: 'update', tags: ['pedidos'], description: 'Cancela', parameters: schema, execute: ({ id }: { id: string }) => (executed.push(`cancelar:${id}`), { ok: true }) }),
  ] as DolfinhosTool<Ctx>[];
}

async function setupOperators() {
  const store = createInMemoryOperatorStore();
  await store.save({ ...defaultChief('t1'), id: 'marina', name: 'Marina', role: 'Pedidos', avatar: avatarFromSeed('marina'), capabilities: [{ tags: ['pedidos'] }], restrictions: [], createdBy: { type: 'user', id: 'ana' } });
  return store;
}

/** Uma conversa de verdade: o chefe aciona a Marina, ela lê e cancela (com aprovação). */
async function realConversation() {
  const executed: string[] = [];
  const operators = await setupOperators();
  const chief = scriptedModel([{ toolCalls: [{ name: 'acionar_operador', input: { operador: 'marina', objetivo: 'Cancelar o pedido 7 se estiver pago' } }] }, { text: 'Pedido 7 cancelado.' }], 'chefe');
  const worker = scriptedModel(
    [
      { toolCalls: [{ name: 'ver_pedido', input: { id: '7' } }] },
      { toolCalls: [{ name: 'cancelar_pedido', input: { id: '7' } }] },
      { toolCalls: [{ name: 'concluir_tarefa', input: { resumo: 'Cancelei o pedido 7.' } }] },
    ],
    'worker',
  );
  const pod = createOrchestrator<Ctx>({ name: 'app', capabilities: tools(executed), model: chief, workerModel: worker, operators: { store: operators } });
  let result: RunResult = await drainRun(runPod({ pod, ctx, message: 'cancele o pedido 7' }), () => {});
  expect(result.status).toBe('awaiting_approval');
  result = await drainRun(runPod({ pod, ctx, ...result, approval: { executionId: result.pending!.executionId, approved: true } }), () => {});
  expect(result.status).toBe('completed');
  return { messages: result.messages, executed };
}

/** A aplicação "de agora": mesmas ferramentas, modelos que nunca deveriam ser chamados. */
async function appNow(options: { schema?: z.ZodObject; drop?: string; policies?: PolicyRule<Ctx>[] } = {}) {
  const executed: string[] = [];
  const never = scriptedModel([{ error: 'o modelo real não pode ser chamado na avaliação' }]);
  const all = tools(executed, options.schema).filter((t) => t.name !== options.drop);
  const pod = createOrchestrator<Ctx>({ name: 'app', capabilities: all, model: never, workerModel: never, operators: { store: await setupOperators() } });
  return { pod, executed, policies: options.policies ? [options.policies] : undefined };
}

describe('avaliações (dolfinhos eval)', () => {
  it('grava a conversa, repete sem rodar nada da aplicação e passa enquanto nada muda', async () => {
    const { messages } = await realConversation();
    const now = await appNow();
    const evalCase = await recordEval('cancelar pedido pago', messages, { pod: now.pod, ctx });
    expect(evalCase.messages).toEqual(['cancele o pedido 7']);
    expect(evalCase.expected.map((e) => [e.tool, e.outcome])).toEqual([
      ['acionar_operador', 'ran'],
      ['ver_pedido', 'ran'],
      ['cancelar_pedido', 'asked'],
      ['concluir_tarefa', 'ran'],
    ]);
    expect(evalCase.results[evalCase.steps[1]!.toolCalls[0]!.id]).toEqual({ status: 'success', output: { id: '7', status: 'pago' } });

    const again = await appNow();
    const report = await runEval(JSON.parse(JSON.stringify(evalCase)), { pod: again.pod, ctx });
    expect(report).toMatchObject({ passed: true, differences: [] });
    expect(again.executed).toEqual([]); // nada da aplicação rodou
  });

  it('aponta regra que passou a barrar, parâmetro que mudou e ferramenta que sumiu', async () => {
    const { messages } = await realConversation();
    const evalCase = await recordEval('cancelar', messages, { pod: (await appNow()).pod, ctx });

    const denied = await appNow({ policies: [{ match: { capability: 'cancelar_pedido' }, mode: 'deny', reason: 'Só o financeiro cancela.' }] });
    const r1 = await runEval(evalCase, { pod: denied.pod, ctx, ...(denied.policies ? { policies: denied.policies } : {}) });
    expect(r1.passed).toBe(false);
    expect(r1.differences).toContainEqual(expect.objectContaining({ tool: 'cancelar_pedido', expected: 'asked', actual: expect.stringMatching(/denied|missing/) }));

    const renamed = await appNow({ schema: z.object({ pedidoId: z.string() }) });
    const r2 = await runEval(evalCase, { pod: renamed.pod, ctx });
    expect(r2.differences).toContainEqual(expect.objectContaining({ tool: 'cancelar_pedido', expected: 'asked', actual: 'invalid' }));

    const dropped = await appNow({ drop: 'cancelar_pedido' });
    const r3 = await runEval(evalCase, { pod: dropped.pod, ctx });
    expect(r3.differences).toContainEqual(expect.objectContaining({ tool: 'cancelar_pedido', expected: 'asked' }));
    expect(r3.differences.find((d) => d.tool === 'cancelar_pedido')!.actual).not.toBe('asked');
  });

  it('tira chaves das saídas gravadas', async () => {
    const { messages } = await realConversation();
    const leaky = messages.map((m) =>
      m.role === 'tool'
        ? { ...m, content: m.content.map((p) => (p.type === 'tool-result' ? { ...p, output: { type: 'json' as const, value: { token: 'Bearer abcdefghijklmnop' } } } : p)) }
        : m,
    );
    const evalCase = await recordEval('x', leaky, { pod: (await appNow()).pod, ctx });
    expect(JSON.stringify(evalCase.results)).not.toContain('abcdefghijklmnop');
  });
});

vi.setConfig({ testTimeout: 10_000 });
