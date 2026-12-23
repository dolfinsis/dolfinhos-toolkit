import { timingSafeEqual } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { CapabilityKind, RiskLevel } from '@dolfinhos/core';

/**
 * Descoberta para Express, Fastify e Next.js: lê as rotas da aplicação e
 * monta uma especificação OpenAPI 3. O servidor separado
 * (`APP_OPENAPI_URL`) e o `openApiTools` transformam cada rota em ação, que
 * chama a aplicação com o login da própria pessoa.
 */
export type RouteMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

export interface DiscoveredRoute {
  method: RouteMethod;
  /** Com parâmetros `:nome` (`/cards/:id`). */
  path: string;
  summary?: string;
  description?: string;
  tags?: string[];
  /** JSON Schema dos parâmetros de caminho, da query e do corpo, quando a aplicação declara (Fastify). */
  params?: Record<string, any>;
  query?: Record<string, any>;
  body?: Record<string, any>;
}

/** Ajuste de uma rota, pela chave `"POST /cards/:id/move"`. */
export interface RouteOverride {
  summary?: string;
  description?: string;
  tags?: string[];
  kind?: CapabilityKind;
  risk?: RiskLevel;
  /** Esconde a rota da IA. */
  ignore?: boolean;
  /** Contexto de negócio que o modelo lê (vai no `x-dolfinhos`). */
  rules?: string[];
  effects?: string[];
  examples?: string[];
}

export interface OpenApiFromRoutesOptions {
  /** Nome da aplicação (vai em `info.title` e nos avisos de conteúdo externo). */
  title: string;
  /** Endereço base da API (ex.: `https://app.suaempresa.com.br`). */
  serverUrl?: string;
  /** Ajustes por rota: `{ 'POST /cards/:id/move': { summary: 'Mover negócio', risk: 'high' } }`. */
  routes?: Record<string, RouteOverride>;
  /** Rotas que ficam de fora. Padrão: `DEFAULT_EXCLUDE` (login, cadastro, webhooks, health…). */
  exclude?: RegExp[];
  warn?: (message: string) => void;
}

/** Rotas que a IA não deve chamar: entrar, sair, cadastro, recuperação de senha, webhooks, health e o próprio Dolfinhos. */
export const DEFAULT_EXCLUDE = [
  /(^|\/)(auth|login|logout|signin|signout|signup|register|oauth|callback|password|webhooks?|health|healthz|metrics)(\/|$)/i,
  /(^|\/)(dolfinhos|_next)(\/|$)/i,
];

const METHODS: RouteMethod[] = ['get', 'post', 'put', 'patch', 'delete'];

const operationId = (method: string, path: string) =>
  `${method}_${path
    .split('/')
    .filter(Boolean)
    .map((s) => (s.startsWith(':') ? `by_${s.slice(1)}` : s))
    .join('_')}`
    .replace(/[^a-zA-Z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/_$/, '')
    .slice(0, 64);

/** Só caminhos simples: trechos fixos e `:parametro`. Curinga, opcional e expressão regular ficam de fora. */
const SIMPLE_PATH = /^(\/(:[A-Za-z_][A-Za-z0-9_]*|[A-Za-z0-9._~-]+))*\/?$/;

/** Monta a especificação OpenAPI 3 a partir das rotas descobertas. */
export function openApiFromRoutes(routes: DiscoveredRoute[], options: OpenApiFromRoutesOptions): Record<string, any> {
  const exclude = options.exclude ?? DEFAULT_EXCLUDE;
  const paths: Record<string, Record<string, any>> = {};
  const seen = new Set<string>();
  for (const route of routes) {
    const path = route.path.length > 1 ? route.path.replace(/\/+$/, '') : route.path;
    const key = `${route.method.toUpperCase()} ${path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!SIMPLE_PATH.test(path)) {
      options.warn?.(`${key} ficou de fora: caminho com curinga, parâmetro opcional ou expressão regular.`);
      continue;
    }
    const override = options.routes?.[key] ?? {};
    if (override.ignore || exclude.some((re) => re.test(path))) continue;

    const names = [...path.matchAll(/:([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]!);
    const parameters = [
      ...names.map((name) => ({ name, in: 'path', required: true, schema: route.params?.properties?.[name] ?? { type: 'string' } })),
      ...Object.entries<Record<string, any>>(route.query?.properties ?? {}).map(([name, schema]) => ({
        name,
        in: 'query',
        required: (route.query?.required ?? []).includes(name),
        schema,
      })),
    ];
    const hasBody = route.method !== 'get' && route.method !== 'delete';
    const summary = override.summary ?? route.summary;
    const description = override.description ?? route.description;
    const tags = override.tags ?? route.tags;
    const extension = {
      ...(override.kind ? { kind: override.kind } : {}),
      ...(override.risk ? { risk: override.risk } : {}),
      ...(override.rules?.length ? { rules: override.rules } : {}),
      ...(override.effects?.length ? { effects: override.effects } : {}),
      ...(override.examples?.length ? { examples: override.examples } : {}),
    };
    (paths[path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, '{$1}')] ??= {})[route.method] = {
      operationId: operationId(route.method, path),
      ...(summary ? { summary } : {}),
      ...(description ? { description } : {}),
      ...(tags?.length ? { tags } : {}),
      ...(parameters.length ? { parameters } : {}),
      ...(hasBody ? { requestBody: { required: !!route.body, content: { 'application/json': { schema: route.body ?? { type: 'object', additionalProperties: true } } } } } : {}),
      responses: { '200': { description: 'OK' } },
      ...(Object.keys(extension).length ? { 'x-dolfinhos': extension } : {}),
    };
  }
  return {
    openapi: '3.0.3',
    info: { title: options.title, version: '1.0.0' },
    ...(options.serverUrl ? { servers: [{ url: options.serverUrl }] } : {}),
    paths,
  };
}

/** Caminho de uma camada do Express: `rawPath` no Express 5; no 4, tirado da expressão regular de montagem. */
function layerPath(layer: any): string | null {
  if (typeof layer.rawPath === 'string') return layer.rawPath;
  if (layer.rawPath !== undefined) return null;
  if (layer.regexp?.fast_slash) return '';
  const source: string | undefined = layer.regexp?.source;
  if (!source) return null;
  // Express 4: ^\/api\/(?:([^\/]+?))\/?(?=\/|$)
  let keyIndex = 0;
  const path = source
    .replace(/^\^/, '')
    .replace(/\\\/\?\(\?=\\\/\|\$\)$/, '')
    .replace(/\(\?:\(\[\^\\\/\]\+\?\)\)/g, () => `:${layer.keys?.[keyIndex++]?.name ?? 'param'}`)
    .replace(/\\\//g, '/');
  return /[\\^$()[\]?*+|]/.test(path) ? null : path;
}

/**
 * Rotas de uma aplicação Express (4 ou 5), inclusive as de `Router` montados
 * com `app.use('/api', router)`. Chame depois de registrar as rotas.
 */
export function expressRoutes(app: { _router?: any; router?: any }, warn?: (message: string) => void): DiscoveredRoute[] {
  const out: DiscoveredRoute[] = [];
  const walk = (stack: any[], prefix: string) => {
    for (const layer of stack ?? []) {
      if (layer.route) {
        const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
        for (const p of paths) {
          if (typeof p !== 'string') {
            warn?.(`Uma rota com expressão regular em ${prefix || '/'} ficou de fora.`);
            continue;
          }
          for (const method of METHODS) if (layer.route.methods?.[method]) out.push({ method, path: `${prefix}${p}`.replace(/\/{2,}/g, '/') || '/' });
        }
      } else if (Array.isArray(layer.handle?.stack ?? layer.handle?.router?.stack ?? layer.handle?._router?.stack)) {
        const mount = layerPath(layer);
        if (mount === null) {
          warn?.(`Um Router montado com caminho complexo em ${prefix || '/'} ficou de fora.`);
          continue;
        }
        walk(layer.handle.stack ?? layer.handle.router?.stack ?? layer.handle._router?.stack, `${prefix}${mount === '/' ? '' : mount}`);
      }
    }
  };
  const router = app.router ?? app._router;
  walk(router?.stack ?? [], '');
  return out;
}

/**
 * Coleta as rotas de uma aplicação Fastify, com os JSON Schemas que ela já
 * declara (`schema.body`, `schema.querystring`, `schema.params`). Chame antes
 * de registrar as rotas (é um gancho `onRoute`); rotas com `schema.hide`
 * ficam de fora.
 */
export function fastifyRoutes(fastify: { addHook(name: 'onRoute', hook: (route: any) => void): unknown }): DiscoveredRoute[] {
  const out: DiscoveredRoute[] = [];
  fastify.addHook('onRoute', (route) => {
    const schema = route.schema ?? {};
    if (schema.hide) return;
    for (const m of Array.isArray(route.method) ? route.method : [route.method]) {
      const method = String(m).toLowerCase() as RouteMethod;
      if (!METHODS.includes(method)) continue;
      out.push({
        method,
        path: route.url,
        ...(schema.summary ? { summary: schema.summary } : {}),
        ...(schema.description ? { description: schema.description } : {}),
        ...(schema.tags ? { tags: schema.tags } : {}),
        ...(schema.params ? { params: schema.params } : {}),
        ...(schema.querystring ?? schema.query ? { query: schema.querystring ?? schema.query } : {}),
        ...(schema.body ? { body: schema.body } : {}),
      });
    }
  });
  return out;
}

const ROUTE_FILE = /^route\.(ts|js|mjs|tsx|jsx)$/;
const EXPORTED_METHOD = /export\s+(?:async\s+)?(?:function\s+|const\s+|let\s+)(GET|POST|PUT|PATCH|DELETE)\b|export\s*\{([^}]*)\}/g;

/**
 * Rotas do App Router do Next.js (`app/**\/route.ts`), lendo os arquivos:
 * `[id]` vira `:id`, grupos `(nome)` somem, pastas `_privadas` e `@slots`
 * ficam de fora, e `[...todos]` é avisado e pulado. O Pages Router
 * (`pages/api`) não diz os métodos, então não entra.
 */
export async function nextRoutes(appDir: string, warn?: (message: string) => void): Promise<DiscoveredRoute[]> {
  const out: DiscoveredRoute[] = [];
  const visit = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name.startsWith('_') || entry.name.startsWith('@') || entry.name === 'node_modules') continue;
        await visit(join(dir, entry.name));
        continue;
      }
      if (!ROUTE_FILE.test(entry.name)) continue;
      const segments = relative(appDir, dir).split(sep).filter(Boolean);
      if (segments.some((s) => s.startsWith('[...') || s.startsWith('[[...'))) {
        warn?.(`/${segments.join('/')} ficou de fora: segmento que pega tudo ([...]).`);
        continue;
      }
      const path = `/${segments
        .filter((s) => !/^\(.*\)$/.test(s))
        .map((s) => s.replace(/^\[(.+)\]$/, ':$1'))
        .join('/')}`;
      const source = await readFile(join(dir, entry.name), 'utf8');
      const methods = new Set<string>();
      for (const m of source.matchAll(EXPORTED_METHOD)) {
        if (m[1]) methods.add(m[1]);
        for (const name of m[2]?.split(',') ?? []) {
          const exported = name.split(/\s+as\s+/).pop()!.trim();
          if (/^(GET|POST|PUT|PATCH|DELETE)$/.test(exported)) methods.add(exported);
        }
      }
      for (const method of methods) out.push({ method: method.toLowerCase() as RouteMethod, path });
    }
  };
  await visit(appDir);
  return out.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}

/**
 * Confere o `Authorization: Bearer <token de serviço>` da rota que entrega a
 * especificação, sem vazar o token pelo tempo de resposta. O servidor
 * separado manda o `APP_SERVICE_TOKEN` ao buscar o `APP_OPENAPI_URL`.
 */
export function isServiceRequest(authorization: string | string[] | undefined | null, serviceToken: string | undefined) {
  if (!serviceToken) return false;
  const value = Array.isArray(authorization) ? authorization[0] : authorization;
  const given = Buffer.from(value ?? '');
  const expected = Buffer.from(`Bearer ${serviceToken}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
