import { createInMemoryAdapter, createInMemoryCredentialStore, createInMemoryJobQueue, createPod, defineConnector, defineTool, type Actor, type InboundMessage } from '@dolfinhos/core';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { scriptedModel } from '../../core/test/helpers.js';
import { createDolfinhos } from '../src/index.js';

type Ctx = { actor: Actor; channel: string; tenantId: string | null };

function setup(steps: Parameters<typeof scriptedModel>[0], options: { queue?: boolean } = {}) {
  const sent: Array<{ to: string; text: string; values: Record<string, string> }> = [];
  const polled: InboundMessage[] = [];
  const chat = defineConnector<Ctx>({
    id: 'chat',
    label: 'Chat',
    description: 'x',
    fields: [{ name: 'segredo', label: 'Segredo', secret: true }],
    test: async () => true,
    tools: () => [],
    inbound: {
      channel: 'chat',
      generated: ['token'],
      steps: (v) => [{ label: 'Endereço', value: `{url}?token=${v.token}` }],
      webhook: (req, values) => {
        if (req.query.token !== values.token) return { status: 401, messages: [] };
        const b = req.body as { id: string; de: string; texto: string };
        return { status: 200, body: 'ok', messages: [{ id: b.id, from: b.de, text: b.texto }] };
      },
      reply: async (values, message, text) => void sent.push({ to: message.from, text, values }),
    },
  });
  const caixa = defineConnector<Ctx>({
    id: 'caixa',
    label: 'Caixa',
    description: 'x',
    fields: [{ name: 'senha', label: 'Senha', secret: true }],
    test: async () => true,
    tools: () => [],
    inbound: { channel: 'email', conversation: 'message', steps: () => [], poll: async () => polled.splice(0), reply: async (_v, m, text) => void sent.push({ to: m.from, text, values: {} }) },
  });
  const moved = vi.fn(() => ({ ok: true }));
  const pod = createPod<Ctx>({
    name: 'app',
    entryAgentId: 'a',
    agents: [{ id: 'a', name: 'A', model: scriptedModel(steps), systemPrompt: 's', tools: [defineTool({ name: 'reembolsar', kind: 'action', requiresApproval: true, description: 'x', parameters: z.object({}), execute: moved })] }],
  });
  const queue = options.queue === false ? undefined : createInMemoryJobQueue();
  const store = createInMemoryCredentialStore();
  const d = createDolfinhos<Ctx>({
    pod,
    memory: createInMemoryAdapter(),
    credentials: { store },
    connectors: [chat, caixa],
    pods: { atendimento: pod },
    inboundPod: 'atendimento',
    ...(queue ? { queue } : {}),
    serviceContext: ({ tenantId, actor, channel }) => ({ actor: { ...actor, tenantId }, channel, tenantId }),
  });
  const request = (token: string | undefined, body: unknown) => ({ method: 'POST', query: { token }, headers: {}, body });
  return { d, sent, polled, queue, request, moved };
}

describe('receber pelos conectores', () => {
  it('webhook confere o token da empresa, enfileira e a resposta volta pelo canal', async () => {
    const { d, sent, request } = setup([{ text: 'Oi! Seu pedido sai hoje.' }, { text: 'De nada!' }]);
    const view = await d.connectors.save('t1', 'chat', { segredo: 'abc12345' });
    const token = (await d.connectors.list('t1'))[0]!.inbound!.steps[0]!.value.split('token=')[1]!;
    expect(view.inbound).toMatchObject({ kind: 'webhook', active: true, path: '/inbound/chat/t1', steps: [{ label: 'Endereço', value: `{url}?token=${token}` }] });
    expect(token).toHaveLength(32);

    // Editar mantém o token que a pessoa já colou no provedor.
    await d.connectors.save('t1', 'chat', {});
    expect((await d.connectors.list('t1'))[0]!.inbound!.steps[0]!.value).toContain(token);

    expect(await d.connectors.receive({ connector: 'chat', tenant: 't1', request: request('errado', {}) })).toEqual({ status: 401 });
    expect(await d.connectors.receive({ connector: 'chat', tenant: 't2', request: request(token, {}) })).toEqual({ status: 404 });
    expect(await d.connectors.receive({ connector: 'nada', tenant: 't1', request: request(token, {}) })).toEqual({ status: 404 });

    const msg = { id: 'm1', de: '5511999999999', texto: 'cadê meu pedido?' };
    expect(await d.connectors.receive({ connector: 'chat', tenant: 't1', request: request(token, msg) })).toEqual({ status: 200, body: 'ok' });
    await d.connectors.receive({ connector: 'chat', tenant: 't1', request: request(token, msg) }); // entregue de novo
    expect(await d.runJobs()).toBe(1);
    expect(sent).toEqual([{ to: '5511999999999', text: 'Oi! Seu pedido sai hoje.', values: { segredo: 'abc12345', token } }]);

    // A segunda mensagem continua a mesma conversa do contato.
    await d.connectors.receive({ connector: 'chat', tenant: 't1', request: request(token, { ...msg, id: 'm2', texto: 'obrigado' }) });
    await d.runJobs();
    expect(sent.at(-1)?.text).toBe('De nada!');
    const session = await d.history({ sessionId: 'inbound:chat:t1:5511999999999', ctx: { actor: { type: 'service', id: 'conector:chat', tenantId: 't1' }, channel: 'bot', tenantId: 't1' } });
    expect(JSON.stringify(session)).toContain('obrigado');

    // Desligado: o webhook some.
    await d.connectors.setEnabled('t1', 'chat', false);
    expect(await d.connectors.receive({ connector: 'chat', tenant: 't1', request: request(token, msg) })).toEqual({ status: 404 });
  });

  it('pedido que espera aprovação responde depois de aprovado; mensagem nova não descarta o pedido', async () => {
    const { d, sent, request, moved } = setup([{ toolCalls: [{ name: 'reembolsar', input: {} }] }, { text: 'Recebi, aguarde.' }, { text: 'Reembolso feito.' }]);
    await d.connectors.save('t1', 'chat', { segredo: 'abc12345' });
    const token = (await d.connectors.list('t1'))[0]!.inbound!.steps[0]!.value.split('token=')[1]!;
    await d.connectors.receive({ connector: 'chat', tenant: 't1', request: request(token, { id: 'm1', de: '5511988887777', texto: 'quero reembolso' }) });
    await d.runJobs();
    expect(sent).toEqual([]);
    const [pending] = await d.approvals.list({ tenantId: 't1' });
    expect(pending).toMatchObject({ sessionId: 'inbound:chat:t1:5511988887777', channel: 'bot', meta: { canal: 'chat', de: '5511988887777' } });

    await d.connectors.receive({ connector: 'chat', tenant: 't1', request: request(token, { id: 'm2', de: '5511988887777', texto: 'e aí?' }) });
    await d.runJobs();
    expect(sent.map((s) => s.text)).toEqual(['Recebi, aguarde.']);
    expect(await d.approvals.list({ tenantId: 't1' })).toHaveLength(1);

    await d.approvals.decide({ tenantId: 't1', sessionId: pending!.sessionId, executionId: pending!.pendingApproval.executionId, approved: true, decidedBy: { type: 'user', id: 'ana' } });
    expect(moved).toHaveBeenCalledOnce();
    expect(sent.map((s) => s.text)).toEqual(['Recebi, aguarde.', 'Reembolso feito.']);
  });

  it('não responde em nome da empresa quando o meta foi montado por outra pessoa', async () => {
    const { d, sent } = setup([{ text: 'qualquer coisa' }]);
    await d.connectors.save('t1', 'chat', { segredo: 'abc12345' });
    await d.chat({
      ctx: { actor: { type: 'user', id: 'bia', tenantId: 't1' }, channel: 'app', tenantId: 't1' },
      message: 'oi',
      meta: { inbound: { connector: 'chat', message: { id: 'x', from: '5511900000000', text: 'oi' } } },
    });
    expect(sent).toEqual([]);
  });

  it('caixa lida pela fila a cada minuto, uma conversa por mensagem; desligar para a série', async () => {
    const { d, sent, polled, queue } = setup([{ text: 'Resposta 1' }]);
    await d.connectors.save('t1', 'caixa', { senha: 'senha-1234' });
    await d.connectors.setEnabled('t1', 'caixa', true); // ligar de novo não cria outra série
    const polls = await queue!.list({ type: 'connector.poll' });
    expect(polls).toHaveLength(1);
    polled.push({ id: '<a@x>', from: 'ze@cliente.com', text: 'Assunto: Nota\n\nCadê a nota?', meta: { subject: 'Nota' } });
    vi.useFakeTimers({ now: Date.parse(polls[0]!.runAt) + 1000, toFake: ['Date'] });
    try {
      await d.runJobs(); // lê a caixa e agenda a próxima
      await d.runJobs(); // responde
    } finally {
      vi.useRealTimers();
    }
    expect(sent).toEqual([{ to: 'ze@cliente.com', text: 'Resposta 1', values: {} }]);
    expect((await queue!.list({ type: 'connector.poll', status: 'queued' })).length).toBe(1);
    expect((await d.connectors.list('t1'))[1]!.inbound).toMatchObject({ kind: 'poll', active: true, path: null });

    await d.connectors.setEnabled('t1', 'caixa', false);
    const [next] = await queue!.list({ type: 'connector.poll', status: 'queued' });
    vi.useFakeTimers({ now: Date.parse(next!.runAt) + 1000, toFake: ['Date'] });
    try {
      await d.runJobs();
    } finally {
      vi.useRealTimers();
    }
    expect(await queue!.list({ type: 'connector.poll', status: 'queued' })).toEqual([]);
  });

  it('sem quem atenda (inboundPod), não recebe: o cliente de fora não cai no assistente interno', async () => {
    const store = createInMemoryCredentialStore();
    const chat = defineConnector({ id: 'chat', label: 'Chat', description: 'x', fields: [], test: async () => true, tools: () => [], inbound: { channel: 'chat', steps: () => [], webhook: () => ({ status: 200, messages: [{ id: '1', from: 'x', text: 'oi' }] }), reply: async () => {} } });
    const d = createDolfinhos({ pod: createPod({ name: 'app', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model: scriptedModel([]), systemPrompt: 's' }] }), memory: createInMemoryAdapter(), credentials: { store }, connectors: [chat] });
    await d.connectors.save('t1', 'chat', {});
    expect((await d.connectors.list('t1'))[0]!.inbound).toMatchObject({ active: false, note: expect.stringContaining('inboundPod') });
    expect(await d.connectors.receive({ connector: 'chat', tenant: 't1', request: { method: 'POST', query: {}, headers: {}, body: {} } })).toEqual({ status: 404 });
  });

  it('sem fila, a leitura da caixa aparece como indisponível', async () => {
    const { d } = setup([], { queue: false });
    await d.connectors.save('t1', 'caixa', { senha: 'senha-1234' });
    expect((await d.connectors.list('t1'))[1]!.inbound).toMatchObject({ active: false, note: expect.stringContaining('fila') });
  });
});
