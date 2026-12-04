import {
  createInMemoryAdapter,
  createInMemoryAuditStore,
  createInMemoryFactStore,
  createInMemoryKnowledgeStore,
  createInMemoryMemoryItemStore,
  createInMemoryOperatorStore,
  createInMemoryReportStore,
  createInMemorySettingsStore,
  createInMemoryTaskStore,
  createInMemoryUsageStore,
} from '@dolfinhos/core';
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStandaloneApp, readConfig, standaloneOptions, studioHtml } from '../src/index.js';

const SECRET = 'um-segredo-de-teste-com-mais-de-32-caracteres';
const spec = { openapi: '3.0.1', info: { title: 'Loja <Teste>' }, servers: [{ url: 'http://127.0.0.1:1/api' }], paths: { '/pedidos': { get: { operationId: 'listarPedidos' } } } };
const config = readConfig({
  DATABASE_URL: 'postgres://x',
  APP_OPENAPI_URL: 'http://127.0.0.1:1/v3/api-docs',
  APP_PUBLIC_URL: 'https://loja.exemplo',
  AUTH_JWT_SECRET: SECRET,
  AI_PROVIDER: 'deepseek',
  AI_API_KEY: 'k',
  AI_MODEL: 'deepseek-chat',
});

function token(payload: Record<string, unknown>) {
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const head = `${enc({ alg: 'HS256' })}.${enc({ exp: Math.floor(Date.now() / 1000) + 300, ...payload })}`;
  return `${head}.${createHmac('sha256', SECRET).update(head).digest('base64url')}`;
}

/** As opções de verdade, com os armazenamentos em memória no lugar do Postgres. */
function memoryOptions() {
  const pool = { query: async () => ({ rows: [], rowCount: 0 }) };
  const { bus: _bus, queue: _queue, ...options } = standaloneOptions(config, { pool, spec, warn: () => {} });
  return {
    ...options,
    memory: createInMemoryAdapter(),
    settings: createInMemorySettingsStore(),
    audit: createInMemoryAuditStore(),
    usage: createInMemoryUsageStore(),
    knowledge: createInMemoryKnowledgeStore(),
    facts: createInMemoryFactStore(),
    memoryItems: createInMemoryMemoryItemStore(),
    board: createInMemoryTaskStore(),
    operators: createInMemoryOperatorStore(),
    reports: createInMemoryReportStore(),
    worker: false,
    migrate: false,
  };
}

let base = '';
let close: () => Promise<void>;
beforeAll(async () => {
  const app = await createStandaloneApp(config, spec, memoryOptions());
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  close = () => app.close();
});
afterAll(() => close());

describe('servidor separado', () => {
  it('/health responde e as rotas exigem login', async () => {
    expect(await (await fetch(`${base}/health`)).json()).toEqual({ ok: true });
    expect((await fetch(`${base}/dolfinhos/settings`)).status).toBe(401);
    expect((await fetch(`${base}/dolfinhos/settings`, { headers: { authorization: `Bearer ${token({ sub: 'bia', roles: ['AGENT'] })}` } })).status).toBe(403);
    expect((await fetch(`${base}/dolfinhos/settings`, { headers: { authorization: `Bearer ${token({ sub: 'ana', roles: ['ADMIN'] })}` } })).status).toBe(200);
  });

  it('as ações vêm do OpenAPI, sem as rotas do próprio servidor', async () => {
    const caps = (await (await fetch(`${base}/dolfinhos/capabilities`, { headers: { authorization: `Bearer ${token({ sub: 'ana', roles: ['ADMIN'] })}` } })).json()) as Array<{ name: string }>;
    const names = caps.map((c) => c.name);
    expect(names).toContain('listarPedidos');
    expect(names.some((n) => /health|studio/.test(n))).toBe(false);
  });

  it('/studio entrega a página com CSP e não pode ser embutida; os arquivos vêm de /studio/assets', async () => {
    const page = await fetch(`${base}/studio`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(page.headers.get('content-security-policy')).toContain("connect-src 'self'");
    expect(page.headers.get('cache-control')).toBe('no-store');
    const html = await page.text();
    expect(html).toContain('data-app-name="Loja &#60;Teste&#62;"');
    expect(html).toContain('data-app-url="https://loja.exemplo"');
    const js = await fetch(`${base}/studio/assets/studio.js`);
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toContain('javascript');
    expect((await fetch(`${base}/studio/assets/studio.css`)).status).toBe(200);
    expect((await fetch(`${base}/studio/assets/../../package.json`)).status).toBe(404);
  });
});

describe('página do Studio', () => {
  it('escapa o nome e o endereço da aplicação', () => {
    const html = studioHtml({ appName: '"><script>alert(1)</script>', appUrl: 'https://x.exemplo/?a=1&b="2"' });
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('data-app-url="https://x.exemplo/?a=1&#38;b=&#34;2&#34;"');
  });
});
