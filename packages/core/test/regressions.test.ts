import type { ModelMessage } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createPod, defineTool, initialChatState, reduceChatEvent, type ChatState } from '../src/index.js';
import { closeOrphanCalls, historyWindow, recentWindow } from '../src/run.js';
import { collect, scriptedModel } from './helpers.js';

// Cenários vindos da revisão de código: cada teste reproduz um defeito corrigido.

const sensitive = (log: string[], extra: Partial<Parameters<typeof defineTool>[0]> = {}) =>
  defineTool({
    name: 'enviar',
    description: 'Envia',
    parameters: z.object({ v: z.string() }),
    requiresApproval: true,
    execute: ({ v }) => {
      log.push(v);
      return 'ok';
    },
    ...extra,
  });

describe('regressões', () => {
  it('a aprovação vale uma vez só, mesmo que o provedor repita o id da chamada', async () => {
    const log: string[] = [];
    const model = scriptedModel([
      { toolCalls: [{ name: 'enviar', input: { v: 'A' }, id: 'call_0' }] },
      { toolCalls: [{ name: 'enviar', input: { v: 'B' }, id: 'call_0' }] },
    ]);
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model, systemPrompt: 's', tools: [sensitive(log)] }] });

    const first = await collect({ pod, ctx: {}, message: 'vai' });
    const second = await collect({
      pod,
      ctx: {},
      ...first.result,
      approval: { executionId: first.result.pending!.executionId, approved: true },
    });

    expect(log).toEqual(['A']);
    expect(second.result.status).toBe('awaiting_approval');
  });

  it('Parar também cancela as tools que ainda estão na fila', async () => {
    const controller = new AbortController();
    const log: string[] = [];
    const slow = defineTool({
      name: 'lenta',
      kind: 'read',
      description: 'l',
      parameters: z.object({}),
      execute: () => {
        controller.abort();
        return 'ok';
      },
    });
    const email = defineTool({ name: 'email', requiresApproval: false, description: 'e', parameters: z.object({}), execute: () => void log.push('email') });
    const model = scriptedModel([{ toolCalls: [{ name: 'lenta', input: {} }, { name: 'email', input: {} }] }]);
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model, systemPrompt: 's', tools: [slow, email] }] });

    const { result, events } = await collect({ pod, ctx: {}, message: 'vai', abortSignal: controller.signal });

    expect(log).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: 'run.error', code: 'aborted' });
    // Toda chamada continua com seu resultado, para o histórico seguir válido.
    expect(result.messages.filter((m) => m.role === 'tool')).toHaveLength(2);
  });

  it('erro em canExecute ou no schema vira resultado de erro, sem quebrar a sessão', async () => {
    const boom = defineTool({
      name: 'boom',
      description: 'b',
      parameters: z.object({}).refine(async () => {
        throw new Error('banco fora do ar');
      }),
      execute: () => 'nunca',
    });
    const model = scriptedModel([{ toolCalls: [{ name: 'boom', input: {} }] }, { text: 'Falhou, tente depois.' }]);
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model, systemPrompt: 's', tools: [boom] }] });

    const { result, events } = await collect({ pod, ctx: {}, message: 'vai' });
    expect(events.find((e) => e.type === 'tool.result')).toMatchObject({ status: 'error', output: { error: 'banco fora do ar' } });
    expect(result.status).toBe('completed');
  });

  it('fecha chamadas órfãs de uma execução interrompida antes de chamar o modelo', async () => {
    const broken: ModelMessage[] = [
      { role: 'user', content: 'move' },
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'x1', toolName: 'mover', input: {} }] },
      { role: 'user', content: 'e aí?' },
    ];
    const model = scriptedModel([{ text: 'Voltei.' }]);
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model, systemPrompt: 's' }] });

    const { result } = await collect({ pod, ctx: {}, messages: broken, message: 'oi' });

    expect(result.status).toBe('completed');
    expect(result.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'user', 'user', 'assistant']);
  });

  it('não fecha a chamada que está esperando aprovação', () => {
    const history: ModelMessage[] = [{ role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'p1', toolName: 'enviar', input: {} }] }];
    const pending = { executionId: 'e', call: { agentId: 'a', toolCallId: 'p1', toolName: 'enviar', input: {} }, queue: [] };
    expect(closeOrphanCalls(history, pending)).toHaveLength(1);
    expect(closeOrphanCalls(history, null)).toHaveLength(2);
  });

  it('a janela de histórico começa sempre numa mensagem do usuário', () => {
    const turn = (n: number): ModelMessage[] => [
      { role: 'user', content: `u${n}` },
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: `c${n}`, toolName: 't', input: {} }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: `c${n}`, toolName: 't', output: { type: 'json', value: 1 } }] },
      { role: 'assistant', content: `r${n}` },
    ];
    const history = [...turn(1), ...turn(2), ...turn(3)];
    const window = recentWindow(history, 6);
    expect(window[0]).toEqual({ role: 'user', content: 'u3' });
    expect(window).toHaveLength(4);
    expect(recentWindow(history, 100)).toBe(history);
  });

  it('a janela cortada mantém o pedido longo do usuário e avisa quantas saíram', () => {
    const pedido = `Configure assim: ${'detalhe '.repeat(60)}`;
    const history: ModelMessage[] = [
      { role: 'user', content: pedido },
      { role: 'assistant', content: 'Plano pronto, aprova?' },
      { role: 'user', content: 'sim' },
      { role: 'assistant', content: 'Feito em parte, sigo?' },
      { role: 'user', content: 'sim' },
      { role: 'assistant', content: 'ok' },
    ];
    const { messages, cut } = historyWindow(history, 2);
    expect(cut).toBe(4);
    expect(messages).toHaveLength(3);
    expect(messages[0]!.content).toContain(pedido);
    expect(messages.slice(1)).toEqual(history.slice(4));
    expect(historyWindow(history, 2, false).messages).toEqual(history.slice(4));
    expect(historyWindow(history, 100)).toEqual({ messages: history, cut: 0 });
    // Só respostas curtas cortadas: nada a manter.
    expect(historyWindow(history.slice(2), 2).messages).toEqual(history.slice(4));
  });

  it('corta saída de tool gigante', async () => {
    const big = defineTool({ name: 'big', kind: 'read', description: 'b', parameters: z.object({}), execute: () => 'x'.repeat(50_000) });
    const model = scriptedModel([{ toolCalls: [{ name: 'big', input: {} }] }, { text: 'ok' }]);
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model, systemPrompt: 's', tools: [big] }] });
    const { events } = await collect({ pod, ctx: {}, message: 'vai' });
    expect(events.find((e) => e.type === 'tool.result')).toMatchObject({ output: { truncated: true } });
  });

  it('reducer: aprovação já decidida limpa o card; handoff não vira linha de tool', () => {
    let state: ChatState = { ...initialChatState, pendingApproval: { executionId: 'e', agentId: 'a', toolCallId: 'c', toolName: 't', args: {} } };
    state = reduceChatEvent(state, { type: 'run.error', code: 'approval_not_found', message: 'x' });
    expect(state.pendingApproval).toBeNull();
    state = reduceChatEvent(state, { type: 'tool.result', agentId: 'a', toolCallId: 'h', toolName: 'transfer_to_b', status: 'error', output: {} });
    expect(state.messages).toHaveLength(0);
    state = { ...state, pendingApproval: { executionId: 'e', agentId: 'a', toolCallId: 'c', toolName: 't', args: {} } };
    state = reduceChatEvent(state, { type: 'run.completed', status: 'completed', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 }, durationMs: 1 });
    expect(state.pendingApproval).toBeNull();
  });
});

describe('modelInputSchema', () => {
  it('converte schemas com data e transformação pelo lado da entrada', async () => {
    const { modelInputSchema } = await import('../src/index.js');
    const { asSchema } = await import('ai');
    const schema = z.object({
      quando: z.coerce.date(),
      telefone: z.string().transform((v) => v.replace(/\D/g, '')),
      tipo: z.enum(['A', 'B']).default('A'),
    });
    const json = (await asSchema(modelInputSchema(schema)).jsonSchema) as { properties: Record<string, unknown> };
    expect(Object.keys(json.properties)).toEqual(['quando', 'telefone', 'tipo']);
    expect(json.properties.telefone).toMatchObject({ type: 'string' });
  });
});

vi.setConfig({ testTimeout: 10_000 });
