import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createPod, defineTool } from '../src/index.js';
import { collect, scriptedModel } from './helpers.js';

const ctx = { tenantId: 't1', userId: 'u1', permissions: ['tickets:write'] };

function ticketTool(execute = vi.fn(async (input: { ticketId: string }, _ctx?: unknown) => ({ ok: true, id: input.ticketId }))) {
  return {
    execute,
    tool: defineTool({
      name: 'fechar_ticket',
      description: 'Fecha um ticket',
      parameters: z.object({ ticketId: z.string() }),
      requiresApproval: true,
      approvalSummary: ({ ticketId }) => `Fechar o ticket ${ticketId}`,
      execute: (input, c) => execute(input, c as never),
    }),
  };
}

describe('runPod', () => {
  it('responde texto e grava o histórico', async () => {
    const pod = createPod({
      name: 'p',
      entryAgentId: 'a',
      agents: [{ id: 'a', name: 'Agente A', model: scriptedModel([{ text: 'Olá!' }]), systemPrompt: 'Seja breve.' }],
    });
    const { types, result, events } = await collect({ pod, ctx, message: 'oi' });

    expect(types).toEqual(['agent.active', 'text.delta', 'run.completed']);
    expect(events[1]).toMatchObject({ chunk: 'Olá!', agentId: 'a' });
    expect(result.status).toBe('completed');
    expect(result.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(result.usage).toEqual({ inputTokens: 10, outputTokens: 5, totalTokens: 15, cachedInputTokens: 0 });
    expect(result.modelUsage).toEqual([{ model: 'mock-provider:mock', calls: 1, inputTokens: 10, cachedInputTokens: 0, outputTokens: 5 }]);
  });

  it('executa tool segura com o contexto do servidor e devolve o resultado ao modelo', async () => {
    const execute = vi.fn(async (input: { q: string }, c: typeof ctx, _meta?: unknown) => ({ found: input.q, tenant: c.tenantId }));
    const search = defineTool({
      name: 'buscar_kb',
      kind: 'read',
      description: 'Busca na base',
      parameters: z.object({ q: z.string() }),
      execute,
    });
    const model = scriptedModel([{ toolCalls: [{ name: 'buscar_kb', input: { q: 'vpn' } }] }, { text: 'Achei.' }]);
    const pod = createPod({
      name: 'p',
      entryAgentId: 'a',
      agents: [{ id: 'a', name: 'A', model, systemPrompt: 's', tools: [search] }],
    });

    const { types, result, events } = await collect({ pod, ctx, message: 'vpn caiu', screen: { ticketId: 'T-9' } });

    expect(types).toEqual(['agent.active', 'tool.calling', 'tool.result', 'text.delta', 'run.completed']);
    expect(execute).toHaveBeenCalledOnce();
    expect(execute.mock.calls[0]![1]).toBe(ctx);
    expect(execute.mock.calls[0]![2]).toMatchObject({ screen: { ticketId: 'T-9' }, agentId: 'a' });
    expect(events[2]).toMatchObject({ status: 'success', output: { found: 'vpn', tenant: 't1' } });
    expect(result.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);

    // O segundo prompt enviado ao modelo traz o resultado da tool e a tela atual.
    const second = model.doStreamCalls[1]!.prompt;
    expect(JSON.stringify(second)).toContain('"found":"vpn"');
    expect(JSON.stringify(model.doStreamCalls[0]!.prompt[0])).toContain('T-9');
  });

  it('devolve erro de validação ao modelo sem executar a tool', async () => {
    const { tool, execute } = ticketTool();
    const model = scriptedModel([{ toolCalls: [{ name: 'fechar_ticket', input: { ticketId: 42 } }] }, { text: 'Corrigindo.' }]);
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model, systemPrompt: 's', tools: [tool] }] });

    const { events, result } = await collect({ pod, ctx, message: 'fecha' });

    expect(execute).not.toHaveBeenCalled();
    const toolResult = events.find((e) => e.type === 'tool.result');
    expect(toolResult).toMatchObject({ status: 'error' });
    expect(JSON.stringify(toolResult)).toContain('ticketId');
    expect(result.status).toBe('completed');
    // Cada tool-call do histórico tem exatamente um tool-result.
    const results = result.messages.filter((m) => m.role === 'tool');
    expect(results).toHaveLength(1);
  });

  it('transfere entre agentes (handoff) e o novo agente responde', async () => {
    const triagem = scriptedModel([{ toolCalls: [{ name: 'transfer_to_n2', input: { reason: 'bug técnico' } }] }], 'triagem');
    const n2 = scriptedModel([{ text: 'Sou o N2.' }], 'n2');
    const pod = createPod({
      name: 'p',
      entryAgentId: 'triagem',
      agents: [
        { id: 'triagem', name: 'Triagem', model: triagem, systemPrompt: 'Classifique.', handoffs: ['n2'] },
        { id: 'n2', name: 'Especialista N2', description: 'Resolve bugs.', model: n2, systemPrompt: 'Resolva.' },
      ],
    });

    const { events, result } = await collect({ pod, ctx, message: 'erro 500' });

    expect(events.filter((e) => e.type === 'agent.active')).toEqual([
      { type: 'agent.active', agentId: 'triagem', agentName: 'Triagem' },
      { type: 'agent.active', agentId: 'n2', agentName: 'Especialista N2', fromAgentId: 'triagem', reason: 'bug técnico' },
    ]);
    expect(events.find((e) => e.type === 'text.delta')).toMatchObject({ agentId: 'n2' });
    expect(result.activeAgentId).toBe('n2');
    expect(triagem.doStreamCalls[0]!.tools!.map((t) => t.name)).toEqual(['transfer_to_n2']);
    expect(JSON.stringify(n2.doStreamCalls[0]!.prompt[0])).toContain('Resolva.');
    // O agente que recebe não vê a chamada de transferência: a última mensagem é o pedido do usuário.
    const seen = n2.doStreamCalls[0]!.prompt;
    expect(JSON.stringify(seen)).not.toContain('transfer_to_');
    expect(seen.at(-1)).toMatchObject({ role: 'user' });
    // O agente que recebe sabe que assumiu, de quem e por quê.
    expect(JSON.stringify(n2.doStreamCalls[0]!.prompt[0])).toContain('O agente \\"Triagem\\" transferiu a conversa para você (motivo: bug técnico)');
  });

  it('pausa em tool com aprovação e só executa depois do aprovar', async () => {
    const { tool, execute } = ticketTool();
    const model = scriptedModel([
      { toolCalls: [{ name: 'fechar_ticket', input: { ticketId: 'T-1' } }] },
      { text: 'Ticket fechado.' },
    ]);
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model, systemPrompt: 's', tools: [tool] }] });

    const first = await collect({ pod, ctx, message: 'fecha o T-1' });
    expect(first.types).toEqual(['agent.active', 'tool.approval_required', 'run.completed']);
    expect(first.events.at(-1)).toMatchObject({ status: 'awaiting_approval' });
    expect(first.result.status).toBe('awaiting_approval');
    expect(execute).not.toHaveBeenCalled();
    const pending = first.result.pending!;
    const approvalEvent = first.events[1] as { executionId: string; args: unknown };
    expect(approvalEvent.executionId).toBe(pending.executionId);
    expect(approvalEvent.args).toEqual({ ticketId: 'T-1' });
    expect(first.events[1]).toMatchObject({ summary: 'Fechar o ticket T-1' });
    expect(pending.summary).toBe('Fechar o ticket T-1');

    const second = await collect({
      pod,
      ctx,
      messages: first.result.messages,
      activeAgentId: first.result.activeAgentId,
      pending,
      approval: { executionId: pending.executionId, approved: true },
    });
    expect(second.types).toEqual(['agent.active', 'tool.calling', 'tool.result', 'text.delta', 'run.completed']);
    expect(execute).toHaveBeenCalledOnce();
    expect(second.result.pending).toBeNull();
  });

  it('registra recusa sem executar a tool', async () => {
    const { tool, execute } = ticketTool();
    const model = scriptedModel([{ toolCalls: [{ name: 'fechar_ticket', input: { ticketId: 'T-1' } }] }, { text: 'Ok, não fechei.' }]);
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model, systemPrompt: 's', tools: [tool] }] });

    const first = await collect({ pod, ctx, message: 'fecha' });
    const pending = first.result.pending!;
    const second = await collect({
      pod,
      ctx,
      messages: first.result.messages,
      pending,
      approval: { executionId: pending.executionId, approved: false, reason: 'ainda não' },
    });

    expect(execute).not.toHaveBeenCalled();
    expect(second.events.find((e) => e.type === 'tool.result')).toMatchObject({
      status: 'rejected',
      output: { rejected: true, rejectedBy: 'user', reason: 'ainda não' },
    });
    expect(second.result.status).toBe('completed');
  });

  it('aprovação vencida ou de capacidade mudada não executa', async () => {
    const { tool, execute } = ticketTool();
    const steps = [{ toolCalls: [{ name: 'fechar_ticket', input: { ticketId: 'T-1' } }] }, { text: 'Não deu.' }];
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model: scriptedModel(steps), systemPrompt: 's', tools: [tool] }] });
    const first = await collect({ pod, ctx, message: 'fecha' });
    const pending = first.result.pending!;
    expect(pending.createdAt).toBeTruthy();
    expect(pending.fingerprint).toMatch(/^[0-9a-f]{64}$/);

    const approve = (p: typeof pod, changed = pending) =>
      collect({ pod: p, ctx, messages: first.result.messages, pending: changed, approval: { executionId: pending.executionId, approved: true } });

    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    const expired = await approve(createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model: scriptedModel([{ text: 'x' }]), systemPrompt: 's', tools: [tool] }] }), { ...pending, createdAt: old });
    expect(expired.events.find((e) => e.type === 'tool.result')).toMatchObject({ status: 'rejected', output: { rejectedBy: 'system', reason: expect.stringContaining('venceu') } });

    // A rota ganhou um parâmetro obrigatório entre o pedido e a aprovação.
    const changedTool = defineTool({ ...tool, parameters: z.object({ ticketId: z.string(), motivo: z.string() }) });
    const changed = await approve(createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model: scriptedModel([{ text: 'x' }]), systemPrompt: 's', tools: [changedTool] }] }));
    expect(changed.events.find((e) => e.type === 'tool.result')).toMatchObject({ status: 'rejected', output: { rejectedBy: 'system', reason: expect.stringContaining('mudou') } });
    expect(execute).not.toHaveBeenCalled();
  });

  it('rejeita executionId errado', async () => {
    const { tool } = ticketTool();
    const model = scriptedModel([{ toolCalls: [{ name: 'fechar_ticket', input: { ticketId: 'T-1' } }] }]);
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model, systemPrompt: 's', tools: [tool] }] });
    const first = await collect({ pod, ctx, message: 'fecha' });

    const second = await collect({
      pod,
      ctx,
      messages: first.result.messages,
      pending: first.result.pending,
      approval: { executionId: 'outro', approved: true },
    });
    expect(second.events.at(-1)).toMatchObject({ type: 'run.error', code: 'approval_not_found' });
    expect(second.result.pending).toEqual(first.result.pending);
  });

  it('nova mensagem com aprovação pendente recusa a chamada e segue', async () => {
    const { tool, execute } = ticketTool();
    const model = scriptedModel([{ toolCalls: [{ name: 'fechar_ticket', input: { ticketId: 'T-1' } }] }, { text: 'Certo.' }]);
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model, systemPrompt: 's', tools: [tool] }] });
    const first = await collect({ pod, ctx, message: 'fecha' });

    const second = await collect({ pod, ctx, messages: first.result.messages, pending: first.result.pending, message: 'deixa pra lá' });

    expect(execute).not.toHaveBeenCalled();
    expect(second.result.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'user', 'assistant']);
    expect(second.result.status).toBe('completed');
  });

  it('não expõe tool quando canExecute retorna false', async () => {
    const admin = defineTool({
      name: 'apagar',
      description: 'Apaga',
      parameters: z.object({}),
      canExecute: (c: typeof ctx) => c.permissions.includes('admin'),
      execute: () => 'apagado',
    });
    const model = scriptedModel([{ toolCalls: [{ name: 'apagar', input: {} }] }, { text: 'Não posso.' }]);
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model, systemPrompt: 's', tools: [admin] }] });

    const { events } = await collect({ pod, ctx, message: 'apaga tudo' });

    expect(model.doStreamCalls[0]!.tools ?? []).toHaveLength(0);
    // Mesmo que o modelo invente a chamada, ela não roda.
    expect(events.find((e) => e.type === 'tool.result')).toMatchObject({ status: 'error' });
  });

  it('o modelo lê regras, efeitos e exemplos da capacidade', async () => {
    const cancelar = defineTool({
      name: 'cancelar_pedido',
      description: 'Cancela um pedido.',
      rules: ['Só antes de faturar.'],
      effects: ['Devolve o estoque.'],
      parameters: z.object({}),
      execute: () => 'ok',
    });
    const model = scriptedModel([{ text: 'ok' }]);
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model, systemPrompt: 's', tools: [cancelar] }] });
    await collect({ pod, ctx, message: 'oi' });
    const sent = model.doStreamCalls[0]!.tools!.find((t) => t.name === 'cancelar_pedido') as { description?: string };
    expect(sent.description).toBe('Cancela um pedido.\nRegras:\n- Só antes de faturar.\nEfeitos:\n- Devolve o estoque.');
  });

  it('ações recebem chave de idempotência estável entre tentativas do mesmo trabalho', async () => {
    const keys: Array<string | undefined> = [];
    const criar = defineTool({ name: 'criar', kind: 'create', description: 'c', parameters: z.object({ n: z.number() }), execute: (_i, _c, m) => void keys.push(m.idempotencyKey) });
    const ler = defineTool({ name: 'ler', kind: 'read', description: 'l', parameters: z.object({}), execute: (_i, _c, m) => void keys.push(m.idempotencyKey) });
    const steps = () => [{ toolCalls: [{ name: 'criar', input: { n: 1 }, id: 'a' }, { name: 'criar', input: { n: 1 }, id: 'b' }, { name: 'ler', input: {}, id: 'c' }] }, { text: 'ok' }];
    const attempt = (scope?: string) =>
      collect({ pod: createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model: scriptedModel(steps()), systemPrompt: 's', tools: [criar, ler] }] }), ctx, message: 'vai', policies: [[{ id: 'livre', match: { capability: 'criar' }, mode: 'auto' }]], ...(scope ? { idempotencyScope: scope } : {}) });

    await attempt('job-1');
    const [first, second, read] = keys.splice(0);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(second).not.toBe(first); // duas criações iguais de propósito
    expect(read).toBeUndefined();
    await attempt('job-1');
    expect(keys.splice(0).slice(0, 2)).toEqual([first, second]);
    await attempt();
    expect(keys[0]).not.toBe(first);
  });

  it('para em maxTurns', async () => {
    const ping = defineTool({ name: 'ping', kind: 'read', description: 'p', parameters: z.object({}), execute: () => 'pong' });
    const loop = Array.from({ length: 10 }, () => ({ toolCalls: [{ name: 'ping', input: {} }] }));
    const pod = createPod({
      name: 'p',
      entryAgentId: 'a',
      maxTurns: 3,
      agents: [{ id: 'a', name: 'A', model: scriptedModel(loop), systemPrompt: 's', tools: [ping] }],
    });

    const { events, result } = await collect({ pod, ctx, message: 'vai' });
    expect(events.at(-1)).toMatchObject({ type: 'run.error', code: 'max_turns_exceeded' });
    expect(result.status).toBe('failed');
    expect(events.filter((e) => e.type === 'tool.result')).toHaveLength(3);
  });

  it('converte falha do provedor em run.error', async () => {
    const pod = createPod({
      name: 'p',
      entryAgentId: 'a',
      agents: [{ id: 'a', name: 'A', model: scriptedModel([{ error: 'chave inválida' }]), systemPrompt: 's' }],
    });
    const { events, result } = await collect({ pod, ctx, message: 'oi' });
    expect(events.at(-1)).toMatchObject({ type: 'run.error', code: 'provider_error' });
    expect(result.status).toBe('failed');
  });

  it('injeta o contexto do backend no prompt', async () => {
    const model = scriptedModel([{ text: 'ok' }]);
    const pod = createPod({
      name: 'p',
      entryAgentId: 'a',
      context: ({ ctx: c, screen }) => ({ tenant: c.tenantId, deal: `Negócio ${String(screen.dealId)}` }),
      agents: [{ id: 'a', name: 'A', model, systemPrompt: ({ ctx: c }) => `Usuário ${c.userId}` }],
    });
    await collect({ pod, ctx, message: 'oi', screen: { dealId: 7 } });
    const system = JSON.stringify(model.doStreamCalls[0]!.prompt[0]);
    expect(system).toContain('Usuário u1');
    expect(system).toContain('Negócio 7');
  });
});

describe('createPod', () => {
  const model = scriptedModel([]);
  it('valida entry, handoffs e duplicatas', () => {
    expect(() => createPod({ name: 'p', entryAgentId: 'x', agents: [{ id: 'a', name: 'A', model, systemPrompt: '' }] })).toThrow(
      /entryAgentId/,
    );
    expect(() =>
      createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model, systemPrompt: '', handoffs: ['b'] }] }),
    ).toThrow(/não existe/);
    expect(() =>
      createPod({
        name: 'p',
        entryAgentId: 'a',
        agents: [
          { id: 'a', name: 'A', model, systemPrompt: '' },
          { id: 'a', name: 'A2', model, systemPrompt: '' },
        ],
      }),
    ).toThrow(/duplicado/);
    expect(() => defineTool({ name: 'transfer_to_x', description: '', parameters: z.object({}), execute: () => 1 })).toThrow(
      /reservado/,
    );
  });
});
