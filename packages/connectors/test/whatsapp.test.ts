import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { evolution, messagingTools, normalizePhone, replyToMessages, whatsappCloud } from '../src/index.js';

const recorder = () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.1' }], key: { id: 'evo-1' } }), { status: 200 });
  }) as typeof globalThis.fetch;
  return { calls, fetch };
};

const cloudBody = {
  object: 'whatsapp_business_account',
  entry: [
    {
      changes: [
        {
          field: 'messages',
          value: {
            contacts: [{ wa_id: '5511999990000', profile: { name: 'Ana' } }],
            messages: [
              { from: '5511999990000', id: 'wamid.a', timestamp: '1764849600', type: 'text', text: { body: 'Quero a segunda via' } },
              { from: '5511999990000', id: 'wamid.b', timestamp: '1764849601', type: 'image', image: { id: 'mid-1', mime_type: 'image/jpeg', caption: 'comprovante' } },
              { from: '5511999990000', id: 'wamid.c', timestamp: '1764849602', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'b1', title: 'Falar com atendente' } } },
            ],
            statuses: [{ id: 'wamid.z', status: 'delivered' }],
          },
        },
      ],
    },
  ],
};

describe('WhatsApp Cloud API', () => {
  const cloud = whatsappCloud({ phoneNumberId: '123', accessToken: 'tok', appSecret: 'segredo', verifyToken: 'meu-token', fetch: recorder().fetch });

  it('normaliza texto, mídia e botão; ignora status de entrega', () => {
    const msgs = cloud.parse(cloudBody);
    expect(msgs.map((m) => m.text)).toEqual(['Quero a segunda via', 'comprovante', 'Falar com atendente']);
    expect(msgs[0]).toMatchObject({ provider: 'whatsapp-cloud', from: '5511999990000', contactName: 'Ana', isGroup: false, timestamp: '2025-12-04T12:00:00.000Z' });
    expect(msgs[1]!.media).toEqual({ kind: 'image', id: 'mid-1', mimeType: 'image/jpeg' });
  });

  it('confere a assinatura do webhook e o desafio de verificação', () => {
    const raw = JSON.stringify(cloudBody);
    const signature = `sha256=${createHmac('sha256', 'segredo').update(raw).digest('hex')}`;
    expect(cloud.verify({ rawBody: raw, headers: { 'X-Hub-Signature-256': signature } })).toBe(true);
    expect(cloud.verify({ rawBody: raw + ' ', headers: { 'x-hub-signature-256': signature } })).toBe(false);
    expect(cloud.verify({ rawBody: raw, headers: {} })).toBe(false);
    expect(cloud.challenge({ 'hub.mode': 'subscribe', 'hub.verify_token': 'meu-token', 'hub.challenge': '42' })).toBe('42');
    expect(cloud.challenge({ 'hub.mode': 'subscribe', 'hub.verify_token': 'errado', 'hub.challenge': '42' })).toBeNull();
  });

  it('envia texto pela Graph API', async () => {
    const r = recorder();
    const sent = await whatsappCloud({ phoneNumberId: '123', accessToken: 'tok', fetch: r.fetch }).sendText('+55 (11) 99999-0000', 'Olá');
    expect(sent.id).toBe('wamid.1');
    expect(r.calls[0]!.url).toBe('https://graph.facebook.com/v23.0/123/messages');
    expect(JSON.parse(String(r.calls[0]!.init.body))).toMatchObject({ to: '5511999990000', type: 'text', text: { body: 'Olá' } });
  });
});

describe('Evolution API', () => {
  const body = {
    event: 'messages.upsert',
    instance: 'suporte',
    data: { key: { remoteJid: '5511988887777@s.whatsapp.net', fromMe: false, id: 'E1' }, pushName: 'Bruno', message: { extendedTextMessage: { text: 'Meu pedido atrasou' } }, messageTimestamp: 1764849600 },
  };

  it('normaliza a mensagem e ignora as que a própria conta enviou', () => {
    const evo = evolution({ baseUrl: 'https://evo.test', instance: 'suporte', apiKey: 'k', webhookToken: 't' });
    expect(evo.parse(body)).toMatchObject([{ provider: 'evolution', id: 'E1', from: '5511988887777', contactName: 'Bruno', text: 'Meu pedido atrasou', isGroup: false }]);
    expect(evo.parse({ ...body, data: { ...body.data, key: { ...body.data.key, fromMe: true } } })).toEqual([]);
    expect(evo.parse({ event: 'MESSAGES_UPSERT', data: { ...body.data, key: { remoteJid: '123@g.us', id: 'G', participant: '5511900001111@s.whatsapp.net' } } })[0]).toMatchObject({ isGroup: true, author: '5511900001111' });
    expect(evo.parse({ event: 'connection.update', data: {} })).toEqual([]);
  });

  it('confere o token do webhook (a Evolution não assina)', () => {
    const evo = evolution({ baseUrl: 'https://evo.test', instance: 'suporte', apiKey: 'k', webhookToken: 'abc' });
    expect(evo.verify({ query: { token: 'abc' } })).toBe(true);
    expect(evo.verify({ headers: { 'x-webhook-token': 'abc' } })).toBe(true);
    expect(evo.verify({ query: { token: 'abd' } })).toBe(false);
    expect(evolution({ baseUrl: 'https://evo.test', instance: 's', apiKey: 'k' }).verify({ query: { token: '' } })).toBe(false);
  });

  it('envia texto pela instância', async () => {
    const r = recorder();
    await evolution({ baseUrl: 'https://evo.test/', instance: 'suporte', apiKey: 'k', fetch: r.fetch }).sendText('5511988887777', 'Oi');
    expect(r.calls[0]!.url).toBe('https://evo.test/message/sendText/suporte');
    expect((r.calls[0]!.init.headers as Record<string, string>).apikey).toBe('k');
    expect(JSON.parse(String(r.calls[0]!.init.body))).toEqual({ number: '5511988887777', text: 'Oi' });
  });
});

describe('envio pelos operadores e resposta automática', () => {
  it('a ferramenta é do tipo send, resume o pedido e respeita o limite de destino', async () => {
    const r = recorder();
    const [tool] = messagingTools({ adapter: evolution({ baseUrl: 'https://evo.test', instance: 's', apiKey: 'k', fetch: r.fetch }), canSendTo: (to) => (to.startsWith('55') ? true : 'Só números do Brasil.') });
    expect(tool).toMatchObject({ name: 'whatsapp_enviar', kind: 'send', entity: 'contact' });
    expect(await tool!.approvalSummary!({ para: '5511988887777', texto: 'Seu boleto' }, {})).toBe('Enviar WhatsApp para 5511988887777: "Seu boleto"');
    await expect(tool!.execute({ para: '14155550100', texto: 'oi' }, {}, { agentId: 'a', toolCallId: '1', screen: {} })).rejects.toThrow('Só números do Brasil.');
    expect(await tool!.execute({ para: '5511988887777', texto: 'oi' }, {}, { agentId: 'a', toolCallId: '1', screen: {} })).toMatchObject({ enviado: true, id: 'evo-1' });
    expect(() => normalizePhone('123')).toThrow();
  });

  it('responde cada mensagem pelo mesmo provedor; quem espera aprovação não recebe nada ainda', async () => {
    const r = recorder();
    const adapter = whatsappCloud({ phoneNumberId: '123', accessToken: 'tok', fetch: r.fetch });
    const chats: any[] = [];
    const results = await replyToMessages(cloudBody, {
      adapter,
      ctx: (m) => ({ tenantId: 't1', phone: m.from }),
      pod: 'bot',
      dolfinhos: {
        async chat(args) {
          chats.push(args);
          return args.message.includes('atendente') ? { status: 'awaiting_approval', text: '' } : { status: 'completed', text: `Recebi: ${args.message}` };
        },
      },
    });
    expect(chats.map((c) => c.sessionKey)).toEqual(['whatsapp-cloud:5511999990000:wamid.a', 'whatsapp-cloud:5511999990000:wamid.b', 'whatsapp-cloud:5511999990000:wamid.c']);
    expect(chats[0]).toMatchObject({ pod: 'bot', ctx: { tenantId: 't1' }, meta: { canal: 'whatsapp', contato: 'Ana' } });
    expect(results.map((x) => x.replied)).toEqual([true, true, false]);
    expect(r.calls).toHaveLength(2);
  });
});
