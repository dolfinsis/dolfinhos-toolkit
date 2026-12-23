import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { apiBaseUrl, readConfig, standaloneOptions } from '../src/index.js';

const SECRET = 'um-segredo-de-teste-com-mais-de-32-caracteres';
const env = {
  DATABASE_URL: 'postgres://localhost/dolfinhos',
  APP_OPENAPI_URL: 'http://app:8080/v3/api-docs',
  APP_SERVICE_TOKEN: 'servico-123',
  AUTH_JWT_SECRET: SECRET,
  ADMIN_ROLES: 'ADMIN, GERENTE',
  AI_PROVIDER: 'deepseek',
  AI_API_KEY: 'sk-teste',
  AI_MODEL: 'deepseek-chat',
};

const spec = {
  openapi: '3.0.1',
  info: { title: 'Loja' },
  servers: [{ url: '/api' }],
  paths: {
    '/pedidos/{id}': {
      get: { operationId: 'verPedido', tags: ['pedidos'], parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }] },
      delete: { operationId: 'cancelarPedido', tags: ['pedidos'], parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }] },
    },
    '/clientes': { get: { operationId: 'listarClientes', tags: ['clientes'] } },
    '/auth/login': { post: { operationId: 'entrar' } },
  },
};

const pool = { query: vi.fn(async () => ({ rows: [], rowCount: 0 })) };
const fakeModuleRef = {} as never;

function sign(payload: Record<string, unknown>, secret: string) {
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const head = `${enc({ alg: 'HS256' })}.${enc({ exp: Math.floor(Date.now() / 1000) + 300, ...payload })}`;
  return `${head}.${createHmac('sha256', secret).update(head).digest('base64url')}`;
}
const token = (payload: Record<string, unknown>) => sign(payload, SECRET);

describe('configuração pelo ambiente', () => {
  it('junta tudo o que falta numa mensagem só', () => {
    expect(() => readConfig({ AI_PROVIDER: 'deepseek' })).toThrow(/DATABASE_URL[\s\S]*APP_OPENAPI_URL[\s\S]*AUTH_JWT_SECRET, AUTH_JWKS_URL ou AUTH_INTROSPECT_URL[\s\S]*AI_PROVIDER, AI_API_KEY e AI_MODEL juntos/);
    expect(() => readConfig({ ...env, AUTH_INTROSPECT_URL: 'http://app/me' })).toThrow('um (e só um)');
    expect(() => readConfig({ ...env, AI_PROVIDER: undefined, AI_API_KEY: undefined, AI_MODEL: undefined })).toThrow('DOLFINHOS_SECRET');
  });

  it('lê os padrões', () => {
    const config = readConfig(env);
    expect(config).toMatchObject({ port: 4000, adminRoles: ['ADMIN', 'GERENTE'], app: { tenantHeader: 'x-tenant-id', readOnly: false }, auth: { kind: 'jwt', claims: { user: 'sub', tenant: 'tenant_id', roles: 'roles' } } });
    expect(config.auth.claims).not.toHaveProperty('requireTenant');
    expect(readConfig({ ...env, AUTH_CLAIM_TENANT: 'org' }).auth.claims).toMatchObject({ tenant: 'org', requireTenant: true });
    expect(apiBaseUrl(config, spec)).toBe('http://app:8080/api');
    expect(apiBaseUrl(readConfig({ ...env, APP_BASE_URL: 'https://loja.interna' }), spec)).toBe('https://loja.interna');
  });
});

describe('opções do módulo', () => {
  it('a pessoa chama a aplicação com o próprio token; bots e agenda, com o de serviço e a empresa', async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? 'GET', headers: Object.fromEntries(new Headers(init?.headers)) });
      return Response.json({ id: '7', status: 'pago' });
    }) as unknown as typeof fetch;
    const options = standaloneOptions(readConfig(env), { pool, spec, fetch: fetchImpl, warn: () => {} });

    const ctx = (await options.context({ headers: { authorization: `Bearer ${token({ sub: 'ana', tenant_id: 'loja-1', roles: ['GERENTE'] })}` } }))!;
    expect(ctx).toMatchObject({ tenantId: 'loja-1', userId: 'ana', actor: { type: 'user', id: 'ana', roles: ['GERENTE'] } });
    expect(options.canManage!(ctx)).toBe(true);
    expect(await options.context({ headers: { authorization: 'Bearer falso' } })).toBeNull();

    const pod = options.pod!({ capabilities: [], call: (async () => null) as never, moduleRef: fakeModuleRef });
    const ver = pod.catalog.find((t) => t.name === 'verPedido')!;
    expect(pod.catalog.find((t) => t.name === 'cancelarPedido')?.kind).toBe('delete');
    expect(pod.catalog.some((t) => t.name === 'entrar')).toBe(false);

    // O Nest põe em `credentials` o Authorization e o cookie da requisição.
    await ver.execute({ id: '7' }, { ...ctx, credentials: { authorization: 'Bearer da-ana' } }, { toolCallId: 'c1' } as never);
    expect(calls[0]).toMatchObject({ url: 'http://app:8080/api/pedidos/7', method: 'GET', headers: { authorization: 'Bearer da-ana' } });
    expect(calls[0]!.headers['x-tenant-id']).toBeUndefined();

    const service = await options.serviceContext!({ tenantId: 'loja-1', actor: { type: 'service', id: 'agenda' }, channel: 'schedule', moduleRef: fakeModuleRef });
    await ver.execute({ id: '7' }, service, { toolCallId: 'c2' } as never);
    expect(calls[1]!.headers).toMatchObject({ authorization: 'Bearer servico-123', 'x-tenant-id': 'loja-1' });
  });

  it('embutido noutra aplicação: identidade assinada por ela, sem banco, e chamadas marcadas', async () => {
    const secret = 'segredo-entre-a-aplicacao-e-o-motor-123';
    const config = readConfig({ DOLFINHOS_EMBEDDED_SECRET: secret, APP_BASE_URL: 'http://127.0.0.1:8000', APP_SERVICE_TOKEN: 'svc', AI_PROVIDER: 'deepseek', AI_API_KEY: 'k', AI_MODEL: 'm' });
    expect(config).toMatchObject({ databaseUrl: null, port: 0, auth: { kind: 'embedded' } });
    const fetchImpl = vi.fn(async () => Response.json({})) as unknown as typeof fetch;
    const options = standaloneOptions(config, { pool: null, spec, fetch: fetchImpl, warn: () => {} });
    const claims = { sub: 'ana', tenant_id: 'loja-1', roles: ['ADMIN'], exp: Math.floor(Date.now() / 1000) + 60 };
    const ctx = await options.context({ headers: { 'x-dolfinhos-identity': sign(claims, secret) } });
    expect(ctx).toMatchObject({ tenantId: 'loja-1', userId: 'ana' });
    // O token da própria aplicação, ou uma identidade assinada com outra chave, não entram.
    expect(await options.context({ headers: { authorization: `Bearer ${sign(claims, secret)}` } })).toBeNull();
    expect(await options.context({ headers: { 'x-dolfinhos-identity': sign(claims, 'outra-chave-qualquer-com-32-caracteres!') } })).toBeNull();
    const pod = options.pod!({ capabilities: [], call: (async () => null) as never, moduleRef: fakeModuleRef });
    await pod.catalog.find((t) => t.name === 'verPedido')!.execute({ id: '7' }, { ...ctx!, credentials: { cookie: 's=1' } }, { toolCallId: 'c' } as never);
    expect(vi.mocked(fetchImpl).mock.calls[0]![1]!.headers).toMatchObject({ cookie: 's=1', 'x-dolfinhos-call': 'svc' });
  });

  it('só leitura e por etiqueta', () => {
    const options = standaloneOptions(readConfig({ ...env, APP_READ_ONLY: 'true', APP_INCLUDE_TAGS: 'pedidos' }), { pool, spec, warn: () => {} });
    const pod = options.pod!({ capabilities: [], call: (async () => null) as never, moduleRef: fakeModuleRef });
    const app = pod.catalog.map((t) => t.name).filter((n) => /Pedido|Clientes/.test(n));
    expect(app).toEqual(['verPedido']);
  });

  it('avisa o que vai faltar', () => {
    const warn = vi.fn();
    standaloneOptions(readConfig({ ...env, APP_SERVICE_TOKEN: undefined, APP_INCLUDE_TAGS: 'nada' }), { pool, spec, warn });
    expect(warn.mock.calls.map((c) => c[0]).join(' ')).toMatch(/nenhuma ação[\s\S]*APP_SERVICE_TOKEN/);
  });
});

describe('postgresStores', () => {
  it('serve no defineDolfinhos e cria o barramento só com pg.Pool', async () => {
    const { postgresStores } = await import('@dolfinhos/db-postgres');
    const { defineDolfinhos } = await import('@dolfinhos/nestjs');
    const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    const stores: import('@dolfinhos/nestjs').DolfinhosStores = postgresStores({ query });
    expect(stores.bus).toBeUndefined();
    expect(postgresStores({ query, connect: async () => ({}) }).bus).toBeDefined();
    const options = defineDolfinhos({ context: () => null, model: 'x' as never, stores });
    expect(options.memory).toBe(stores.memory);
    expect(options.operators).toBe(stores.operators);
  });
});
