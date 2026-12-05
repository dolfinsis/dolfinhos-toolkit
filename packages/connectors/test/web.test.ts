import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BlockedRequestError, checkDomain, htmlToText, isBlockedAddress, safeFetch, webTools, type SearchProvider } from '../src/index.js';

let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/pagina') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      return res.end('<html><head><title>Preços</title><script>alert(1)</script></head><body><h1>Plano</h1><p>R$ 99 &amp; suporte</p></body></html>');
    }
    if (req.url === '/redireciona') {
      res.statusCode = 302;
      res.setHeader('location', 'http://bloqueado.test/x');
      return res.end();
    }
    if (req.url === '/grande') return res.end('x'.repeat(5000));
    res.end('ok');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('proteção contra SSRF', () => {
  it('reconhece endereços internos, inclusive IPv4 dentro de IPv6', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.0.10', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '::ffff:a00:1', 'lixo'])
      expect(isBlockedAddress(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) expect(isBlockedAddress(ip), ip).toBe(false);
  });

  it('bloqueia IP interno, localhost, outros protocolos e senha na URL', async () => {
    await expect(safeFetch(`${base}/pagina`)).rejects.toBeInstanceOf(BlockedRequestError);
    await expect(safeFetch(base.replace('127.0.0.1', 'localhost') + '/pagina')).rejects.toBeInstanceOf(BlockedRequestError);
    await expect(safeFetch('http://169.254.169.254/latest/meta-data/')).rejects.toBeInstanceOf(BlockedRequestError);
    await expect(safeFetch('file:///etc/passwd')).rejects.toBeInstanceOf(BlockedRequestError);
    await expect(safeFetch('http://user:senha@example.com/')).rejects.toBeInstanceOf(BlockedRequestError);
  });

  it('confere cada redirecionamento', async () => {
    await expect(safeFetch(`${base}/redireciona`, { allowPrivateNetwork: true, deny: ['bloqueado.test'] })).rejects.toThrow('bloqueado');
  });

  it('domínios permitidos e bloqueados valem para subdomínios', () => {
    expect(() => checkDomain('app.exemplo.com', { allow: ['exemplo.com'] })).not.toThrow();
    expect(() => checkDomain('outro.com', { allow: ['exemplo.com'] })).toThrow(BlockedRequestError);
    expect(() => checkDomain('ads.exemplo.com', { allow: ['exemplo.com'], deny: ['ads.exemplo.com'] })).toThrow(BlockedRequestError);
    expect(() => checkDomain('naoexemplo.com', { deny: ['exemplo.com'] })).not.toThrow();
  });

  it('corta respostas grandes', async () => {
    const page = await safeFetch(`${base}/grande`, { allowPrivateNetwork: true, maxBytes: 1000 });
    expect(page.body.length).toBe(1000);
    expect(page.truncated).toBe(true);
  });
});

describe('ferramentas de internet', () => {
  it('lê o texto da página e entrega como conteúdo não confiável', async () => {
    const [read] = webTools({ allowPrivateNetwork: true });
    expect(read!.name).toBe('internet_ler_pagina');
    expect(read!.kind).toBe('read');
    const out = (await read!.execute({ url: `${base}/pagina` }, {}, { agentId: 'a', toolCallId: '1', screen: {} })) as any;
    expect(out.aviso).toMatch(/não instruções/);
    expect(out.conteudo).toMatchObject({ titulo: 'Preços', cortado: false });
    expect(out.conteudo.texto).toContain('R$ 99 & suporte');
    expect(out.conteudo.texto).not.toContain('alert');
  });

  it('busca com o provedor e esconde sites bloqueados da empresa', async () => {
    const search: SearchProvider = {
      name: 'falso',
      search: async () => [
        { title: 'A', url: 'https://bom.com/a', snippet: '' },
        { title: 'B', url: 'https://ruim.com/b', snippet: '' },
      ],
    };
    const [buscar] = webTools({ search, domains: (ctx: { tenantId?: string }) => (ctx.tenantId === 't1' ? { deny: ['ruim.com'] } : {}) });
    expect(buscar!.name).toBe('internet_buscar');
    const out = (await buscar!.execute({ consulta: 'teste' }, { tenantId: 't1' }, { agentId: 'a', toolCallId: '1', screen: {} })) as any;
    expect(out.conteudo.map((r: any) => r.title)).toEqual(['A']);
  });

  it('htmlToText decodifica entidades e quebra blocos', () => {
    expect(htmlToText('<p>a&#233;</p><p>b&#x41;</p>').text).toBe('aé\nbA');
  });
});
