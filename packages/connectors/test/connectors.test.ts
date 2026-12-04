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
