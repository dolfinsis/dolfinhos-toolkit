import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadSpec, readConfig, startStandalone } from '../src/index.js';

const SECRET = 'um-segredo-de-teste-com-mais-de-32-caracteres';
const spec = { openapi: '3.0.1', info: { title: 'Loja' }, paths: { '/pedidos': { get: { operationId: 'listarPedidos', tags: ['pedidos'] } } } };

function token(payload: Record<string, unknown>) {
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const head = `${enc({ alg: 'HS256' })}.${enc({ exp: Math.floor(Date.now() / 1000) + 300, ...payload })}`;
  return `${head}.${createHmac('sha256', SECRET).update(head).digest('base64url')}`;
}

const baseEnv = { DATABASE_URL: 'postgres://x', AUTH_JWT_SECRET: SECRET, AI_PROVIDER: 'deepseek', AI_API_KEY: 'k', AI_MODEL: 'deepseek-chat' };

let fake: Server;
let specUrl = '';
beforeAll(async () => {
  fake = createServer((req, res) => {
    if (req.url === '/yaml') return res.end('openapi: 3.0.1');
    if (req.url === '/v2') return res.end(JSON.stringify({ swagger: '2.0' }));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ...spec, auth: req.headers.authorization ?? null }));
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  specUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => fake.close(() => r())));

describe('leitura da especificação', () => {
  it('manda o token de serviço e recusa YAML e Swagger 2 com mensagem clara', async () => {
    const config = readConfig({ ...baseEnv, APP_OPENAPI_URL: `${specUrl}/v3/api-docs`, APP_SERVICE_TOKEN: 'svc' });
    expect((await loadSpec(config)).auth).toBe('Bearer svc');
    await expect(loadSpec(readConfig({ ...baseEnv, APP_OPENAPI_URL: `${specUrl}/yaml` }))).rejects.toThrow('/v3/api-docs');
    await expect(loadSpec(readConfig({ ...baseEnv, APP_OPENAPI_URL: `${specUrl}/v2` }))).rejects.toThrow('OpenAPI 3');
    await expect(loadSpec(readConfig({ ...baseEnv, APP_OPENAPI_URL: 'http://127.0.0.1:1/x' }))).rejects.toThrow('A aplicação está no ar?');
  });

  it('para com mensagem clara se o Postgres não responde', async () => {
    const config = readConfig({ ...baseEnv, DATABASE_URL: 'postgres://ninguem@127.0.0.1:1/nada', APP_OPENAPI_URL: `${specUrl}/v3/api-docs` });
    await expect(startStandalone(config)).rejects.toThrow('Não consegui conectar ao Postgres');
  });
});

const url = process.env.DOLFINHOS_TEST_DATABASE_URL;

describe.skipIf(!url)('servidor separado com Postgres de verdade', () => {
  it('sobe, cria as tabelas, responde /health, exige login e lista só as ações do OpenAPI', async () => {
    const config = readConfig({ ...baseEnv, DATABASE_URL: url!, PORT: '0', APP_OPENAPI_URL: `${specUrl}/v3/api-docs`, APP_BASE_URL: specUrl });
    const app = await startStandalone({ ...config, port: 0 });
    try {
      const base = await app.getUrl();
      expect(await (await fetch(`${base}/health`)).json()).toEqual({ ok: true });
      expect((await fetch(`${base}/dolfinhos/operators`)).status).toBe(401);
      const caps = (await (await fetch(`${base}/dolfinhos/capabilities`, { headers: { authorization: `Bearer ${token({ sub: 'ana', roles: ['ADMIN'] })}` } })).json()) as Array<{ name: string }>;
      expect(caps.map((c) => c.name)).toContain('listarPedidos');
      expect(caps.map((c) => c.name)).not.toContain('health_health');
    } finally {
      await app.close();
    }
  });
});
