import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import * as http from 'node:http';
import * as https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { defineTool, type DolfinhosTool, type ServerContext } from '@dolfinhos/core';
import { z } from 'zod';
import { untrusted } from './schema.js';

/**
 * Endereços que a internet não deveria alcançar a partir do servidor: rede
 * interna, loopback, link-local (metadados de nuvem em 169.254.169.254),
 * CGNAT, multicast e faixas reservadas.
 */
const BLOCKED = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const)
  BLOCKED.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2001:db8::', 32]] as const) BLOCKED.addSubnet(net, prefix, 'ipv6');

/** `true` se o IP é interno ou reservado (inclusive IPv4 dentro de IPv6, como `::ffff:10.0.0.1`). */
export function isBlockedAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return BLOCKED.check(ip, 'ipv4');
  if (family !== 6) return true;
  const lower = ip.toLowerCase();
  const embedded = lower.match(/^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/);
  if (embedded) return BLOCKED.check(embedded[1]!, 'ipv4');
  const hex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const n = (parseInt(hex[1]!, 16) << 16) | parseInt(hex[2]!, 16);
    return BLOCKED.check([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'), 'ipv4');
  }
  return BLOCKED.check(ip, 'ipv6');
}

export class BlockedRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BlockedRequestError';
  }
}

export interface DomainRules {
  /** Só estes domínios (e subdomínios). Vazio: qualquer um. */
  allow?: string[];
  /** Nunca estes domínios (e subdomínios). Vale mais que `allow`. */
  deny?: string[];
}

const matches = (host: string, domain: string) => {
  const d = domain.toLowerCase().replace(/^\*?\./, '');
  return host === d || host.endsWith(`.${d}`);
};

export function checkDomain(host: string, rules: DomainRules = {}) {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (rules.deny?.some((d) => matches(h, d))) throw new BlockedRequestError(`O domínio ${h} está bloqueado para esta empresa.`);
  if (rules.allow?.length && !rules.allow.some((d) => matches(h, d))) throw new BlockedRequestError(`O domínio ${h} não está na lista de sites permitidos.`);
}

export interface SafeFetchOptions extends DomainRules {
  /** Padrão: 10 s. */
  timeoutMs?: number;
  /** Corta a resposta depois disto. Padrão: 2 MB. */
  maxBytes?: number;
  /** Padrão: 5. */
  maxRedirects?: number;
  /**
   * Libera a rede interna. Só para testes ou uma intranet de propósito:
   * com isso o assistente alcança qualquer serviço da sua rede.
   */
  allowPrivateNetwork?: boolean;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export interface SafeFetchResult {
  /** Endereço final, depois dos redirecionamentos. */
  url: string;
  status: number;
  contentType: string;
  body: string;
  truncated: boolean;
}

/**
 * GET para a internet aberta, com proteção contra SSRF: só http/https, sem
 * credenciais na URL, confere o IP na hora de conectar (vale também para
 * DNS que muda de resposta) e confere de novo a cada redirecionamento.
 */
export async function safeFetch(rawUrl: string, options: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 10_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let url = rawUrl;
  for (let hop = 0; hop <= (options.maxRedirects ?? 5); hop++) {
    const target = new URL(url);
    if (target.protocol !== 'http:' && target.protocol !== 'https:') throw new BlockedRequestError('Só endereços http e https.');
    if (target.username || target.password) throw new BlockedRequestError('Endereços com usuário e senha não são aceitos.');
    const host = target.hostname.replace(/^\[|\]$/g, '');
    checkDomain(host, options);
    if (!options.allowPrivateNetwork && isIP(host) && isBlockedAddress(host)) throw new BlockedRequestError('Endereço da rede interna bloqueado.');

    const response = await request(target, options, signal);
    if (response.status >= 300 && response.status < 400 && response.location) {
      url = new URL(response.location, target).toString();
      continue;
    }
    return { url: target.toString(), status: response.status, contentType: response.contentType, body: response.body, truncated: response.truncated };
  }
  throw new BlockedRequestError('Redirecionamentos demais.');
}

function request(url: URL, options: SafeFetchOptions, signal: AbortSignal) {
  const maxBytes = options.maxBytes ?? 2_000_000;
  // O IP é conferido aqui, no momento da conexão: não adianta o DNS responder um IP público na checagem e um interno depois.
  const lookup = (hostname: string, opts: any, callback: (...args: any[]) => void) => {
    dnsLookup(hostname, { ...opts, all: true }, (error, addresses: LookupAddress[]) => {
      if (error) return callback(error);
      const list = Array.isArray(addresses) ? addresses : [];
      if (!list.length) return callback(new BlockedRequestError(`Não encontrei o endereço de ${hostname}.`));
      if (!options.allowPrivateNetwork && list.some((a) => isBlockedAddress(a.address))) return callback(new BlockedRequestError('Endereço da rede interna bloqueado.'));
      if (opts?.all) return callback(null, list);
      callback(null, list[0]!.address, list[0]!.family);
    });
  };
  const client = url.protocol === 'https:' ? https : http;
  return new Promise<{ status: number; contentType: string; location?: string; body: string; truncated: boolean }>((resolve, reject) => {
    const req = client.request(
      url,
      {
        method: 'GET',
        lookup: lookup as any,
        signal,
        headers: { 'user-agent': 'DolfinhosBot/1.0 (+https://github.com/dolfinsis/dolfinhos-toolkit)', accept: 'text/html,application/json,text/plain;q=0.9,*/*;q=0.5', ...options.headers },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = typeof res.headers.location === 'string' ? res.headers.location : undefined;
        if (status >= 300 && status < 400 && location) {
          res.resume();
          return resolve({ status, contentType: '', location, body: '', truncated: false });
        }
        const chunks: Buffer[] = [];
        let size = 0;
        let truncated = false;
        res.on('data', (chunk: Buffer) => {
          if (truncated) return;
          size += chunk.length;
          if (size > maxBytes) {
            chunks.push(chunk.subarray(0, chunk.length - (size - maxBytes)));
            truncated = true;
            res.destroy();
            finish();
            return;
          }
          chunks.push(chunk);
        });
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve({ status, contentType: String(res.headers['content-type'] ?? ''), body: Buffer.concat(chunks).toString('utf8'), truncated });
        };
        res.on('end', finish);
        res.on('error', (e) => (truncated ? finish() : reject(e)));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

/**
 * `lookup` para `net.connect`/`tls.connect` que recusa a rede interna: o IP é
 * conferido na hora de conectar. Use com hosts que a empresa digitou (SMTP,
 * servidor próprio), para ninguém apontar o servidor para dentro da sua rede.
 */
export function publicLookup(hostname: string, opts: any, callback: (...args: any[]) => void) {
  dnsLookup(hostname, { ...opts, all: true }, (error, addresses: LookupAddress[]) => {
    if (error) return callback(error);
    const list = Array.isArray(addresses) ? addresses : [];
    if (!list.length) return callback(new BlockedRequestError(`Não encontrei o endereço de ${hostname}.`));
    if (list.some((a) => isBlockedAddress(a.address))) return callback(new BlockedRequestError('Endereço da rede interna bloqueado.'));
    if (opts?.all) return callback(null, list);
    callback(null, list[0]!.address, list[0]!.family);
  });
}

/** Recusa host da rede interna (IP literal ou nome que resolve para ela). */
export async function assertPublicHost(host: string) {
  const h = host.replace(/^\[|\]$/g, '');
  if (isIP(h)) {
    if (isBlockedAddress(h)) throw new BlockedRequestError('Endereço da rede interna bloqueado.');
    return;
  }
  await new Promise<void>((resolve, reject) => publicLookup(h, { all: true }, (error: Error | null) => (error ? reject(error) : resolve())));
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Texto legível de uma página HTML (sem scripts, estilos e tags). */
export function htmlToText(html: string) {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? '';
  const text = html
    .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|br|section|article)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) =>
      e[0] === '#' ? String.fromCodePoint(e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENTITIES[e.toLowerCase()] ?? m),
    )
    .replace(/[ \t\f\v\r]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
  return { title: title.replace(/\s+/g, ' '), text };
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

/** Provedor de busca na web (plugável: troque sem mudar os operadores). */
export interface SearchProvider {
  name: string;
  search(query: string, options: { limit: number; signal?: AbortSignal }): Promise<SearchResult[]>;
}

/** Busca pela API do Brave Search. */
export function braveSearch(options: { apiKey: string; country?: string; fetch?: typeof fetch }): SearchProvider {
  const f = options.fetch ?? fetch;
  return {
    name: 'brave',
    async search(query, { limit, signal }) {
      const params = new URLSearchParams({ q: query, count: String(limit), ...(options.country ? { country: options.country } : {}) });
      const res = await f(`https://api.search.brave.com/res/v1/web/search?${params}`, { headers: { accept: 'application/json', 'x-subscription-token': options.apiKey }, ...(signal ? { signal } : {}) });
      if (!res.ok) throw new Error(`A busca respondeu ${res.status}.`);
      const data = (await res.json()) as { web?: { results?: Array<{ title?: string; url?: string; description?: string }> } };
      return (data.web?.results ?? []).slice(0, limit).map((r) => ({ title: r.title ?? '', url: r.url ?? '', snippet: htmlToText(r.description ?? '').text }));
    },
  };
}

/** Busca pela API da Tavily. */
export function tavilySearch(options: { apiKey: string; fetch?: typeof fetch }): SearchProvider {
  const f = options.fetch ?? fetch;
  return {
    name: 'tavily',
    async search(query, { limit, signal }) {
      const res = await f('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${options.apiKey}` },
        body: JSON.stringify({ query, max_results: limit }),
        ...(signal ? { signal } : {}),
      });
      if (!res.ok) throw new Error(`A busca respondeu ${res.status}.`);
      const data = (await res.json()) as { results?: Array<{ title?: string; url?: string; content?: string }> };
      return (data.results ?? []).slice(0, limit).map((r) => ({ title: r.title ?? '', url: r.url ?? '', snippet: r.content ?? '' }));
    },
  };
}

export interface WebToolsOptions<TCtx extends object> extends Omit<SafeFetchOptions, 'allow' | 'deny' | 'signal'> {
  /** Sem provedor, só a leitura de páginas entra. Pode ser um por empresa (recebe o contexto). */
  search?: SearchProvider | ((ctx: TCtx) => SearchProvider | Promise<SearchProvider>);
  /** Sites permitidos e bloqueados (por empresa, se quiser: recebe o contexto). */
  domains?: DomainRules | ((ctx: TCtx) => DomainRules | Promise<DomainRules>);
  /** Tamanho máximo do texto entregue ao modelo. Padrão: 20 000 caracteres. */
  maxChars?: number;
  /** Etiquetas das capacidades (para políticas e operadores). Padrão: `['internet']`. */
  tags?: string[];
}

/** Ferramentas de internet: buscar (com um provedor) e ler uma página. Tudo chega ao modelo como conteúdo não confiável. */
export function webTools<TCtx extends object = ServerContext>(options: WebToolsOptions<TCtx> = {}): DolfinhosTool<TCtx>[] {
  const tags = options.tags ?? ['internet'];
  const maxChars = options.maxChars ?? 20_000;
  const rules = async (ctx: TCtx) => (typeof options.domains === 'function' ? await options.domains(ctx) : (options.domains ?? {}));
  const tools: DolfinhosTool<TCtx>[] = [
    defineTool({
      name: 'internet_ler_pagina',
      title: 'Ler página da web',
      description: 'Lê o texto de uma página da internet a partir do endereço (http ou https).',
      kind: 'read',
      risk: 'low',
      tags,
      parameters: z.object({ url: z.string().url().max(2000).describe('Endereço completo da página') }),
      async execute({ url }, ctx: TCtx, meta) {
        const page = await safeFetch(url, { ...options, ...(await rules(ctx)), ...(meta.abortSignal ? { signal: meta.abortSignal } : {}) });
        const isHtml = /html/i.test(page.contentType) || /^\s*<(!doctype|html)/i.test(page.body);
        const { title, text } = isHtml ? htmlToText(page.body) : { title: '', text: page.body };
        return untrusted('uma página da web', {
          url: page.url,
          status: page.status,
          ...(title ? { titulo: title } : {}),
          texto: text.slice(0, maxChars),
          cortado: page.truncated || text.length > maxChars,
        });
      },
    }),
  ];
  if (options.search) {
    const provider = options.search;
    tools.unshift(
      defineTool({
        name: 'internet_buscar',
        title: 'Buscar na internet',
        description: 'Busca na internet e devolve títulos, endereços e resumos. Para ler uma página inteira, use a leitura de página.',
        kind: 'read',
        risk: 'low',
        tags,
        parameters: z.object({ consulta: z.string().min(2).max(300), limite: z.number().int().min(1).max(10).optional() }),
        async execute({ consulta, limite }, ctx: TCtx, meta) {
          const domains = await rules(ctx);
          const results = await (typeof provider === 'function' ? await provider(ctx) : provider).search(consulta, { limit: limite ?? 5, ...(meta.abortSignal ? { signal: meta.abortSignal } : {}) });
          // Resultados de sites bloqueados nem aparecem.
          const allowed = results.filter((r) => {
            try {
              checkDomain(new URL(r.url).hostname, domains);
              return true;
            } catch {
              return false;
            }
          });
          return untrusted('resultados de busca na internet', allowed);
        },
      }),
    );
  }
  return tools;
}
