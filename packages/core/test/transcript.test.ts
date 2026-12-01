import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  addUserMessage,
  createPod,
  defineTool,
  initialChatState,
  reduceChatEvent,
  toSessionSnapshot,
  type ChatState,
} from '../src/index.js';
import { collect, scriptedModel } from './helpers.js';

const strip = (state: Pick<ChatState, 'messages'>) =>
  state.messages.map(({ id: _id, ...m }) => ({ ...m, tools: m.tools.map(({ executionId: _e, ...t }) => t) }));

describe('transcript', () => {
  it('o estado ao vivo (reducer) bate com o snapshot do histórico salvo', async () => {
    const buscar = defineTool({ name: 'buscar', title: 'Busca', kind: 'read', description: 'b', parameters: z.object({ q: z.string() }), execute: ({ q }) => [q] });
    const fechar = defineTool({
      name: 'fechar',
      description: 'Fecha o ticket',
      parameters: z.object({ id: z.string() }),
      requiresApproval: true,
      execute: () => ({ closed: true }),
    });
    const pod = createPod({
      name: 'p',
      entryAgentId: 'tri',
      agents: [
        {
          id: 'tri',
          name: 'Triagem',
          model: scriptedModel([{ text: 'Vou passar.', toolCalls: [{ name: 'transfer_to_n2', input: {} }] }], 'tri'),
          systemPrompt: 's',
          handoffs: ['n2'],
        },
        {
          id: 'n2',
          name: 'N2',
          model: scriptedModel(
            [{ toolCalls: [{ name: 'buscar', input: { q: 'vpn' } }] }, { text: 'Posso fechar?', toolCalls: [{ name: 'fechar', input: { id: 'T1' } }] }, { text: 'Fechado.' }],
            'n2',
          ),
          systemPrompt: 's',
          tools: [buscar, fechar],
        },
      ],
    });

    let live = addUserMessage({ ...initialChatState }, 'vpn caiu');
    const first = await collect({ pod, ctx: {}, message: 'vpn caiu' });
    for (const event of first.events) live = reduceChatEvent(live, event);

    expect(live.status).toBe('awaiting_approval');
    expect(live.pendingApproval).toMatchObject({ toolName: 'fechar', args: { id: 'T1' } });
    const snapshot = toSessionSnapshot({ id: 's', ...first.result }, pod);
    expect(strip(snapshot)).toEqual(strip(live));
    expect(snapshot.pendingApproval).toEqual(live.pendingApproval);

    const second = await collect({
      pod,
      ctx: {},
      messages: first.result.messages,
      activeAgentId: first.result.activeAgentId,
      pending: first.result.pending,
      approval: { executionId: first.result.pending!.executionId, approved: true },
    });
    for (const event of second.events) live = reduceChatEvent(live, event);

    expect(live.status).toBe('idle');
    expect(live.pendingApproval).toBeNull();
    const final = toSessionSnapshot({ id: 's', ...second.result }, pod);
    expect(strip(final)).toEqual(strip(live));
    expect(final.messages.map((m) => [m.role, m.agentName, m.text])).toEqual([
      ['user', undefined, 'vpn caiu'],
      ['assistant', 'Triagem', 'Vou passar.'],
      ['assistant', 'N2', ''],
      ['assistant', 'N2', 'Posso fechar?'],
      ['assistant', 'N2', 'Fechado.'],
    ]);
    expect(final.messages.flatMap((m) => m.tools.map((t) => t.title))).toEqual(['Busca', undefined]);
    expect(final.messages.map((m) => m.tools.map((t) => `${t.toolName}:${t.status}`))).toEqual([
      [],
      [],
      ['buscar:success'],
      ['fechar:success'],
      [],
    ]);
  });
});
