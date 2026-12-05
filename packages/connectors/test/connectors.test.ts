import { createHmac } from 'node:crypto';
import { connectorTools, createInMemoryCredentialStore } from '@dolfinhos/core';
import { describe, expect, it, vi } from 'vitest';
import { assertPublicHost, builtinConnectors, evolutionConnector, smtpConnector, webSearchConnector, whatsappCloudConnector } from '../src/index.js';

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

describe('conectores prontos', () => {
  it('WhatsApp oficial: testa o número com o token e explica a recusa', async () => {
    const fetch = vi.fn(async (_url: unknown, init?: RequestInit) =>
      (init?.headers as Record<string, string>).authorization === 'Bearer bom' ? json({ display_phone_number: '+55 11 9999-9999' }) : json({}, 401),
    );
    const c = whatsappCloudConnector({ fetch: fetch as unknown as typeof globalThis.fetch });
    expect(await c.test({ phoneNumberId: '12345678', accessToken: 'bom' })).toBe(true);
    expect(String(fetch.mock.calls[0]![0])).toBe('https://graph.facebook.com/v23.0/12345678?fields=display_phone_number');
    expect(await c.test({ phoneNumberId: '12345678', accessToken: 'ruim' })).toContain('recusou o token');
    expect(await c.test({ phoneNumberId: '../me', accessToken: 'bom' })).toBe('O id do número tem só dígitos.');
  });

  it('a ação usa os dados da empresa de quem pede, e só com o conector ligado', async () => {
    const store = createInMemoryCredentialStore();
    const fetch = vi.fn(async () => json({ messages: [{ id: 'wamid.1' }] }));
    const [send] = connectorTools([whatsappCloudConnector({ fetch: fetch as unknown as typeof globalThis.fetch })], store);
    await store.set('t1', 'conector:whatsapp-cloud', JSON.stringify({ enabled: true, values: { phoneNumberId: '111', accessToken: 'tok-t1' } }));
    expect(send!.name).toBe('whatsapp_enviar');
    expect(await send!.canExecute!({ tenantId: 't1' })).toBe(true);
    expect(await send!.canExecute!({ tenantId: 't2' })).toBe(false);
    expect(await send!.execute({ para: '5511999999999', texto: 'oi' }, { tenantId: 't1' }, {} as never)).toMatchObject({ enviado: true, id: 'wamid.1' });
    expect(String((fetch.mock.calls[0] as unknown[])[0])).toContain('/111/messages');
  });

  it('Evolution: só https e fora da rede interna', async () => {
    const fetch = vi.fn(async (_url: unknown, _init?: RequestInit) => json({ instance: { state: 'close' } }));
    const c = evolutionConnector({ fetch: fetch as unknown as typeof globalThis.fetch });
    expect(await c.test({ baseUrl: 'http://evo.exemplo.com', instance: 'a', apiKey: 'k' })).toContain('https');
    expect(await c.test({ baseUrl: 'https://169.254.169.254', instance: 'a', apiKey: 'k' })).toContain('rede interna');
    expect(await c.test({ baseUrl: 'https://[::1]', instance: 'a', apiKey: 'k' })).toContain('rede interna');
    expect(fetch).not.toHaveBeenCalled();
    expect(await c.test({ baseUrl: 'https://8.8.8.8', instance: 'a', apiKey: 'k' })).toContain('QR code');
    expect(fetch.mock.calls[0]![1]).toMatchObject({ redirect: 'error', headers: { apikey: 'k' } });
  });

  it('SMTP: recusa servidor na rede interna e remetente inválido', async () => {
    const c = smtpConnector();
    expect(await c.test({ host: '127.0.0.1', from: 'a@b.com' })).toContain('rede interna');
    expect(await c.test({ host: 'smtp.exemplo.com', from: 'sem arroba' })).toContain('remetente');
    expect(await c.test({ host: 'smtp.exemplo.com', port: 'abc', from: 'a@b.com' })).toContain('porta');
    await expect(assertPublicHost('10.0.0.5')).rejects.toThrow('rede interna');
    await expect(assertPublicHost('localhost')).rejects.toThrow('rede interna');
  });

  it('busca: testa a chave no provedor escolhido e dá só a ação de buscar', async () => {
    const fetch = vi.fn(async (url: unknown) => (String(url).includes('tavily') ? json({ results: [] }) : json({}, 401)));
    const c = webSearchConnector({ fetch: fetch as unknown as typeof globalThis.fetch });
    expect(await c.test({ provider: 'tavily', apiKey: 'k' })).toBe(true);
    expect(await c.test({ provider: 'brave', apiKey: 'k' })).toContain('recusou a chave');
    expect(c.tools(async () => ({})).map((t) => t.name)).toEqual(['internet_buscar']);
  });

  it('os conectores prontos não repetem ids nem nomes de ações', () => {
    const all = builtinConnectors();
    expect(new Set(all.map((c) => c.id)).size).toBe(all.length);
    const names = all.flatMap((c) => c.tools(async () => ({})).map((t) => t.name));
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('receber pelos conectores prontos', () => {
  const values = { phoneNumberId: '111', accessToken: 'tok', appSecret: 'segredo-do-app', verifyToken: 'verifica-123' };
  const body = { entry: [{ changes: [{ value: { contacts: [{ wa_id: '5511999999999', profile: { name: 'Zé' } }], messages: [{ id: 'wamid.9', from: '5511999999999', timestamp: '1700000000', type: 'text', text: { body: 'oi' } }] } }] }] };

  it('WhatsApp oficial: verificação do webhook, assinatura e resposta', async () => {
    const fetch = vi.fn(async () => json({ messages: [{ id: 'wamid.10' }] }));
    const inbound = whatsappCloudConnector({ fetch: fetch as unknown as typeof globalThis.fetch }).inbound!;
    expect(inbound.active!({ ...values, appSecret: '' })).toBe(false);
    expect(inbound.webhook!({ method: 'GET', query: { 'hub.mode': 'subscribe', 'hub.verify_token': 'verifica-123', 'hub.challenge': '42' }, headers: {}, body: null }, values)).toEqual({ status: 200, body: '42', messages: [] });
    expect(inbound.webhook!({ method: 'GET', query: { 'hub.mode': 'subscribe', 'hub.verify_token': 'outro', 'hub.challenge': '42' }, headers: {}, body: null }, values).status).toBe(403);

    const raw = JSON.stringify(body);
    const signature = `sha256=${createHmac('sha256', 'segredo-do-app').update(raw).digest('hex')}`;
    expect(inbound.webhook!({ method: 'POST', query: {}, headers: { 'x-hub-signature-256': 'sha256=errada' }, rawBody: raw, body }, values).status).toBe(401);
    expect(inbound.webhook!({ method: 'POST', query: {}, headers: { 'x-hub-signature-256': signature }, rawBody: raw, body }, values)).toEqual({
      status: 200,
      messages: [{ id: 'wamid.9', from: '5511999999999', contactName: 'Zé', text: 'oi' }],
    });
    await inbound.reply(values, { id: 'wamid.9', from: '5511999999999', text: 'oi' }, 'Olá, Zé!');
    expect(JSON.parse(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toMatchObject({ to: '5511999999999', text: { body: 'Olá, Zé!' } });
  });

  it('Evolution: só com o token gerado; grupos ficam de fora', () => {
    const inbound = evolutionConnector().inbound!;
    const v = { baseUrl: 'https://evo.exemplo.com', instance: 'loja', apiKey: 'k', webhookToken: 'tk-1' };
    expect(inbound.steps(v)[0]!.value).toBe('{url}?token=tk-1');
    const evo = (jid: string) => ({ event: 'messages.upsert', data: { key: { id: 'E1', remoteJid: jid, fromMe: false }, pushName: 'Ana', message: { conversation: 'bom dia' }, messageTimestamp: 1700000000 } });
    expect(inbound.webhook!({ method: 'POST', query: { token: 'outro' }, headers: {}, body: evo('5511988887777@s.whatsapp.net') }, v).status).toBe(401);
    expect(inbound.webhook!({ method: 'POST', query: { token: 'tk-1' }, headers: {}, body: evo('5511988887777@s.whatsapp.net') }, v).messages).toEqual([{ id: 'E1', from: '5511988887777', contactName: 'Ana', text: 'bom dia' }]);
    expect(inbound.webhook!({ method: 'POST', query: { token: 'tk-1' }, headers: {}, body: evo('1203630@g.us') }, v).messages).toEqual([]);
  });

  it('e-mail: IMAP opcional, conferido e fora da rede interna', async () => {
    const c = smtpConnector();
    expect(c.inbound!.active!({ host: 'smtp.x.com', from: 'a@b.com' })).toBe(false);
    expect(await c.test({ host: 'smtp.x.com', from: 'a@b.com', imapHost: 'imap.x.com' })).toContain('usuário');
    expect(await c.test({ host: 'smtp.x.com', from: 'a@b.com', user: 'a@b.com', imapHost: 'imap.x.com', imapPort: 'x' })).toContain('porta IMAP');
    await expect(c.inbound!.poll!({ host: 'smtp.x.com', from: 'a@b.com', user: 'a@b.com', pass: 'p', imapHost: '192.168.0.10' })).rejects.toThrow('rede interna');
  });
});
