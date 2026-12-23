import { createInMemoryAdapter, createInMemoryJobQueue, createPod, defineTool, type Actor } from '@dolfinhos/core';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { scriptedModel } from '../../core/test/helpers.js';
import { createDolfinhos, type InboundMessage } from '../src/index.js';

type Ctx = { actor: Actor; channel: string; tenantId: string | null };

function setup(steps: Parameters<typeof scriptedModel>[0], options: { queue?: boolean } = {}) {
  const sent: Array<{ tenantId: string | null; channel: string; to: string; text: string; meta?: Record<string, string> }> = [];
  const moved = vi.fn(() => ({ ok: true }));
  const pod = createPod<Ctx>({
    name: 'app',
    entryAgentId: 'a',
    agents: [{ id: 'a', name: 'A', model: scriptedModel(steps), systemPrompt: 's', tools: [defineTool({ name: 'reembolsar', kind: 'action', requiresApproval: true, description: 'x', parameters: z.object({}), execute: moved })] }],
  });
  const queue = options.queue === false ? undefined : createInMemoryJobQueue();
  const d = createDolfinhos<Ctx>({
    pod,
    memory: createInMemoryAdapter(),
    pods: { atendimento: pod },
    inbound: {
      pod: 'atendimento',
      reply: async ({ tenantId, channel, message, text }) => void sent.push({ tenantId, channel, to: message.from, text, ...(message.meta ? { meta: message.meta } : {}) }),
    },
    ...(queue ? { queue } : {}),
    serviceContext: ({ tenantId, actor, channel }) => ({ actor: { ...actor, tenantId }, channel, tenantId }),
  });
  const msg = (id: string, from: string, text: string): InboundMessage => ({ id, from, text });
  return { d, sent, moved, msg };
}

describe('receber pelos canais da aplicação', () => {
  it('enfileira, ignora entrega repetida e a resposta volta pelo reply da aplicação', async () => {
    const { d, sent, msg } = setup([{ text: 'Oi! Seu pedido sai hoje.' }, { text: 'De nada!' }]);
    await d.inbound.receive({ tenantId: 't1', channel: 'whatsapp', message: msg('m1', '5511999999999', 'cadê meu pedido?') });
    await d.inbound.receive({ tenantId: 't1', channel: 'whatsapp', message: msg('m1', '5511999999999', 'cadê meu pedido?') }); // entregue de novo
    expect(await d.runJobs()).toBe(1);
    expect(sent).toEqual([{ tenantId: 't1', channel: 'whatsapp', to: '5511999999999', text: 'Oi! Seu pedido sai hoje.' }]);

    // A segunda mensagem continua a mesma conversa do contato.
    await d.inbound.receive({ tenantId: 't1', channel: 'whatsapp', message: msg('m2', '5511999999999', 'obrigado') });
    await d.runJobs();
    expect(sent.at(-1)?.text).toBe('De nada!');
    const session = await d.history({ sessionId: 'inbound:whatsapp:t1:5511999999999', ctx: { actor: { type: 'service', id: 'canal:whatsapp', tenantId: 't1' }, channel: 'bot', tenantId: 't1' } });
    expect(JSON.stringify(session)).toContain('obrigado');
  });

  it('pedido que espera aprovação responde depois de aprovado; mensagem nova não descarta o pedido', async () => {
    const { d, sent, moved, msg } = setup([{ toolCalls: [{ name: 'reembolsar', input: {} }] }, { text: 'Recebi, aguarde.' }, { text: 'Reembolso feito.' }]);
    await d.inbound.receive({ tenantId: 't1', channel: 'whatsapp', message: msg('m1', '5511988887777', 'quero reembolso') });
    await d.runJobs();
    expect(sent).toEqual([]);
    const [pending] = await d.approvals.list({ tenantId: 't1' });
    expect(pending).toMatchObject({ sessionId: 'inbound:whatsapp:t1:5511988887777', channel: 'bot', meta: { canal: 'whatsapp', de: '5511988887777' } });

    await d.inbound.receive({ tenantId: 't1', channel: 'whatsapp', message: msg('m2', '5511988887777', 'e aí?') });
    await d.runJobs();
    expect(sent.map((s) => s.text)).toEqual(['Recebi, aguarde.']);
    expect(await d.approvals.list({ tenantId: 't1' })).toHaveLength(1);

    await d.approvals.decide({ tenantId: 't1', sessionId: pending!.sessionId, executionId: pending!.pendingApproval.executionId, approved: true, decidedBy: { type: 'user', id: 'ana' } });
    expect(moved).toHaveBeenCalledOnce();
    expect(sent.map((s) => s.text)).toEqual(['Recebi, aguarde.', 'Reembolso feito.']);
  });

  it('uma conversa por mensagem (e-mail) e o meta volta inteiro para a resposta', async () => {
    const { d, sent } = setup([{ text: 'Resposta 1' }]);
    const message = { id: '<a@x>', from: 'ze@cliente.com', text: 'Cadê a nota?', meta: { subject: 'Nota' } };
    await d.inbound.receive({ tenantId: 't1', channel: 'email', message, conversation: 'message' });
    await d.runJobs();
    expect(sent).toEqual([{ tenantId: 't1', channel: 'email', to: 'ze@cliente.com', text: 'Resposta 1', meta: { subject: 'Nota' } }]);
    const ctx = { actor: { type: 'service' as const, id: 'canal:email', tenantId: 't1' }, channel: 'bot', tenantId: 't1' };
    expect(JSON.stringify(await d.history({ sessionId: 'inbound:email:t1:ze@cliente.com:<a@x>', ctx }))).toContain('Cadê a nota?');
  });

  it('sem fila, roda logo e responde', async () => {
    const { d, sent, msg } = setup([{ text: 'Oi!' }], { queue: false });
    await d.inbound.receive({ tenantId: null, channel: 'site', message: msg('1', 'visitante-9', 'oi') });
    await vi.waitFor(() => expect(sent).toEqual([{ tenantId: null, channel: 'site', to: 'visitante-9', text: 'Oi!' }]));
  });

  it('não responde em nome da empresa quando o meta foi montado por outra pessoa', async () => {
    const { d, sent } = setup([{ text: 'qualquer coisa' }]);
    await d.chat({
      ctx: { actor: { type: 'user', id: 'bia', tenantId: 't1' }, channel: 'app', tenantId: 't1' },
      message: 'oi',
      meta: { inbound: { channel: 'whatsapp', message: { id: 'x', from: '5511900000000', text: 'oi' } } },
    });
    expect(sent).toEqual([]);
  });

  it('recusa canal e mensagem inválidos, e sem `inbound` não recebe', async () => {
    const { d, msg } = setup([]);
    await expect(d.inbound.receive({ tenantId: 't1', channel: 'WhatsApp!', message: msg('1', 'x', 'oi') })).rejects.toThrow('Canal inválido');
    await expect(d.inbound.receive({ tenantId: 't1', channel: 'whatsapp', message: msg('', 'x', 'oi') })).rejects.toThrow('Mensagem inválida');
    await expect(d.inbound.receive({ tenantId: 't1', channel: 'whatsapp', message: msg('1', 'x', '   ') })).rejects.toThrow('Mensagem inválida');

    const plain = createDolfinhos({ pod: createPod({ name: 'app', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model: scriptedModel([]), systemPrompt: 's' }] }), memory: createInMemoryAdapter() });
    await expect(plain.inbound.receive({ tenantId: 't1', channel: 'whatsapp', message: msg('1', 'x', 'oi') })).rejects.toThrow('configure `inbound`');
  });
});
