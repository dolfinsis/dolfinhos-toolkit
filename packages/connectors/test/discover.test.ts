import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { expressRoutes, fastifyRoutes, isServiceRequest, nextRoutes, openApiFromRoutes, openApiTools } from '../src/index.js';

// O Express 5 vem com o @nestjs/platform-express; sem ele, o teste com o Express de verdade é pulado.
const EXPRESS = join(dirname(fileURLToPath(import.meta.url)), '../../../node_modules/.pnpm/express@5.3.0/node_modules/express/index.js');

describe('descoberta para Express, Fastify e Next.js', () => {
  it.skipIf(!existsSync(EXPRESS))('Express 5 de verdade: rotas do app e de Routers montados', async () => {
    const express = (await import(EXPRESS)).default;
    const app = express();
    const ok = (_req: unknown, res: { json(v: unknown): void }) => res.json({});
    app.get('/health', ok);
    app.post('/login', ok);
    const cards = express.Router();
    cards.get('/', ok);
    cards.route('/:id').get(ok).patch(ok).delete(ok);
    cards.post('/:id/move', ok);
    cards.get('/*resto', ok);
    app.use('/api/cards', cards);
    const warn = vi.fn();
    const routes = expressRoutes(app, warn);
    expect(routes).toEqual(
      expect.arrayContaining([
        { method: 'get', path: '/api/cards/' },
        { method: 'patch', path: '/api/cards/:id' },
        { method: 'delete', path: '/api/cards/:id' },
        { method: 'post', path: '/api/cards/:id/move' },
      ]),
    );
    const spec = openApiFromRoutes(routes, { title: 'CRM', serverUrl: 'https://crm.exemplo', routes: { 'POST /api/cards/:id/move': { summary: 'Mover negócio', risk: 'high' } }, warn });
    expect(Object.keys(spec.paths).sort()).toEqual(['/api/cards', '/api/cards/{id}', '/api/cards/{id}/move']);
    expect(spec.paths['/api/cards/{id}/move'].post).toMatchObject({ operationId: 'post_api_cards_by_id_move', summary: 'Mover negócio', 'x-dolfinhos': { risk: 'high' } });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('/api/cards/*resto'));
  });

  it('Express 4: caminho de montagem tirado da expressão regular', () => {
    const route = (path: string, methods: Record<string, boolean>) => ({ route: { path, methods } });
    const app = {
      _router: {
        stack: [
          { name: 'query', handle: () => {}, regexp: { fast_slash: true } },
          route('/ping', { get: true }),
          { name: 'router', regexp: /^\/contas\/(?:([^\/]+?))\/?(?=\/|$)/i, keys: [{ name: 'conta' }], handle: { stack: [route('/faturas', { get: true, post: true })] } },
        ],
      },
    };
    expect(expressRoutes(app)).toEqual([
      { method: 'get', path: '/ping' },
      { method: 'get', path: '/contas/:conta/faturas' },
      { method: 'post', path: '/contas/:conta/faturas' },
    ]);
  });

  it('Fastify: aproveita os JSON Schemas e respeita schema.hide', () => {
    let hook: (route: any) => void = () => {};
    const routes = fastifyRoutes({ addHook: (_name, h) => (hook = h) });
    hook({ method: 'POST', url: '/pedidos/:id/cancelar', schema: { summary: 'Cancelar pedido', tags: ['pedidos'], params: { type: 'object', properties: { id: { type: 'integer' } } }, body: { type: 'object', properties: { motivo: { type: 'string' } }, required: ['motivo'] } } });
    hook({ method: ['GET', 'HEAD'], url: '/pedidos', schema: { querystring: { type: 'object', properties: { status: { type: 'string' } }, required: ['status'] } } });
    hook({ method: 'GET', url: '/interno', schema: { hide: true } });
    const spec = openApiFromRoutes(routes, { title: 'Loja', serverUrl: 'https://loja.exemplo' });
    expect(spec.paths['/pedidos'].get.parameters).toEqual([{ name: 'status', in: 'query', required: true, schema: { type: 'string' } }]);
    expect(spec.paths['/pedidos/{id}/cancelar'].post).toMatchObject({
      summary: 'Cancelar pedido',
      tags: ['pedidos'],
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
      requestBody: { required: true },
    });
    expect(spec.paths['/interno']).toBeUndefined();

    // A especificação vira ações: o tipo vem do verbo, e x-dolfinhos ajusta ou esconde.
    spec.paths['/pedidos'].get['x-dolfinhos'] = { ignore: true };
    const tools = openApiTools({ spec });
    expect(tools.map((t) => [t.name, t.kind])).toEqual([['post_pedidos_by_id_cancelar', 'create']]);
  });

  it('Next.js App Router: lê os métodos exportados e traduz os segmentos', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dlf-next-'));
    const file = async (path: string, content: string) => {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), content);
    };
    try {
      await file('api/clientes/route.ts', 'export async function GET() {}\nexport const POST = async () => {};');
      await file('api/clientes/[id]/route.ts', 'async function handler() {}\nexport { handler as PATCH, handler as DELETE };');
      await file('(painel)/relatorios/route.js', 'export function GET() {}');
      await file('api/auth/[...nextauth]/route.ts', 'export { handler as GET, handler as POST };');
      await file('_interno/route.ts', 'export function GET() {}');
      await file('page.tsx', 'export default function Page() {}');
      const warn = vi.fn();
      expect(await nextRoutes(dir, warn)).toEqual([
        { method: 'get', path: '/api/clientes' },
        { method: 'post', path: '/api/clientes' },
        { method: 'delete', path: '/api/clientes/:id' },
        { method: 'patch', path: '/api/clientes/:id' },
        { method: 'get', path: '/relatorios' },
      ]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('[...nextauth]'));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('deixa de fora login, webhooks e o próprio Dolfinhos; confere o token de serviço', () => {
    const spec = openApiFromRoutes(
      ['/auth/login', '/api/webhooks/stripe', '/dolfinhos/chat', '/health', '/usuarios/:id/password', '/notas'].map((path) => ({ method: 'post' as const, path })),
      { title: 'x' },
    );
    expect(Object.keys(spec.paths)).toEqual(['/notas']);
    expect(isServiceRequest('Bearer segredo', 'segredo')).toBe(true);
    expect(isServiceRequest('Bearer outro!', 'segredo')).toBe(false);
    expect(isServiceRequest(undefined, 'segredo')).toBe(false);
    expect(isServiceRequest('Bearer ', undefined)).toBe(false);
  });
});
