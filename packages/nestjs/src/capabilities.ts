import { defineTool, pathTarget, type CapabilityKind, type CapabilityMeta, type DolfinhosTool } from '@dolfinhos/core';
import { z } from 'zod';
import type { HttpMethod, RouteInfo } from './discovery.js';

/** Contexto que as capacidades descobertas precisam. */
export interface NestDolfinhosContext {
  /** Cabeçalhos usados para chamar a API como o ator (ex.: o Authorization da requisição). */
  credentials?: Record<string, string>;
  [key: string]: unknown;
}

/** Ajustes de uma capacidade: no `dolfinhos.capabilities.json` ou nas opções do módulo. */
export interface CapabilityOverride extends CapabilityMeta {
  title?: string;
  description?: string;
  /** Tira a capacidade do catálogo. */
  ignore?: boolean;
  /** `false`: a IA escreveu e ninguém conferiu. Quem revisa apaga a linha (ou põe `true`). */
  reviewed?: boolean;
}

export interface DiscoveredCapability {
  name: string;
  route: RouteInfo;
  tool: DolfinhosTool<NestDolfinhosContext>;
  /** Presente quando o texto veio da IA e ninguém conferiu. */
  reviewed?: false;
}

export type ApiCaller = (ctx: NestDolfinhosContext, method: HttpMethod, path: string, body?: unknown, headers?: Record<string, string>) => Promise<unknown>;

const snake = (text: string) =>
  text
    .replace(/Controller$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .toLowerCase()
    .replace(/^_|_$/g, '');

const segments = (path: string) => path.split('/').filter(Boolean);

/** Tipo inferido pelo verbo e pelo formato do caminho; `@AiCapability` ou o arquivo gerado podem corrigir. */
export function inferKind(route: Pick<RouteInfo, 'method' | 'path'>): CapabilityKind {
  if (route.method === 'GET') return 'read';
  if (route.method === 'DELETE') return 'delete';
  if (route.method === 'PUT' || route.method === 'PATCH') return 'update';
  const parts = segments(route.path);
  const last = parts.at(-1) ?? '';
  // POST /recurso cria; POST /recurso/:id/acao executa algo sobre um registro existente.
  return last.startsWith(':') || parts.some((p) => p.startsWith(':')) ? 'action' : 'create';
}

/** Primeiro trecho fixo do caminho: agrupa capacidades por área (`cards`, `contacts`). */
export const areaOf = (path: string) => segments(path).find((p) => !p.startsWith(':')) ?? 'root';

const isZod = (schema: unknown): schema is z.ZodType => Boolean(schema && typeof schema === 'object' && '_zod' in schema);

const asZod = (schema: unknown, fallback: z.ZodType): z.ZodType => (isZod(schema) ? schema : fallback);

/** Nomes dos parâmetros de caminho, inclusive vários num trecho (`/files/:name.:ext`). */
export const pathParams = (path: string) => [...path.matchAll(/:(\w+)/g)].map((m) => m[1]!);

const DOT_SEGMENT = /^\.{1,2}$/;
/**
 * `.` e `..` num parâmetro fariam a URL apontar para outra rota (o fetch
 * resolve os pontos), escapando da política que valeu para esta.
 */
const notDotSegment = (schema: z.ZodType) =>
  schema.refine((value) => typeof value !== 'string' || !DOT_SEGMENT.test(value), { message: 'Valor inválido para um parâmetro de caminho.' });

/** Schema de entrada da tool: parâmetros de caminho e de query no topo, corpo em `dados`. */
export function inputSchemaOf(route: RouteInfo) {
  const shape: Record<string, z.ZodType> = {};
  for (const name of pathParams(route.path)) {
    shape[name] = notDotSegment(asZod(route.params[name], z.string().min(1))).describe(`Parâmetro "${name}" do caminho`);
  }
  if (route.querySchema && isZod(route.querySchema) && route.querySchema instanceof z.ZodObject) {
    for (const [key, value] of Object.entries(route.querySchema.shape)) shape[key] ??= (value as z.ZodType).optional();
  }
  for (const [key, schema] of Object.entries(route.queryFields)) shape[key] ??= asZod(schema, z.string()).optional();
  if (route.bodySchema !== undefined) {
    shape.dados = route.bodySchema === null ? z.record(z.string(), z.unknown()).describe('Corpo JSON da requisição') : asZod(route.bodySchema, z.record(z.string(), z.unknown()));
  }
  return z.object(shape);
}

/** Monta o caminho real (com valores) e a query a partir da entrada da tool. */
export function requestOf(route: RouteInfo, input: Record<string, unknown>) {
  const scalar = (key: string) => String(input[key] as string | number | boolean);
  const path = route.path.replace(/:(\w+)/g, (_, key: string) => {
    const value = scalar(key);
    if (DOT_SEGMENT.test(value)) throw new Error(`Valor inválido para o parâmetro "${key}".`);
    return encodeURIComponent(value);
  });
  // Defesa extra: o caminho resolvido tem que ter os mesmos trechos da rota.
  if (new URL(path, 'http://dolfinhos.local').pathname.split('/').length !== route.path.split('/').length) {
    throw new Error('Caminho inválido para esta ação.');
  }
  const queryKeys = [
    ...Object.keys(route.queryFields),
    ...(route.querySchema && isZod(route.querySchema) && route.querySchema instanceof z.ZodObject ? Object.keys(route.querySchema.shape) : []),
  ];
  const query = new URLSearchParams();
  for (const key of new Set(queryKeys)) {
    const value = input[key];
    if (value === undefined || value === null) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      query.append(key, item instanceof Date ? item.toISOString() : typeof item === 'object' ? JSON.stringify(item) : String(item as string | number | boolean));
    }
  }
  return query.size ? `${path}?${query}` : path;
}

/** Listas longas viram as primeiras 30 mais a contagem, para não encher o contexto do modelo. */
export function compact(value: unknown, depth = 0): unknown {
  if (Array.isArray(value)) {
    const items = value.slice(0, 30).map((v) => compact(v, depth + 1));
    return value.length > 30 ? [...items, { restantes: value.length - 30 }] : items;
  }
  if (value && typeof value === 'object' && !(value instanceof Date) && depth < 8) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) if (v !== null && v !== undefined) out[k] = compact(v, depth + 1);
    return out;
  }
  return value;
}

const nameOf = (record: unknown) => {
  const r = record as Record<string, unknown> | null;
  const nested = (r?.contact ?? r?.user) as Record<string, unknown> | undefined;
  const label = r?.name ?? r?.title ?? r?.label ?? r?.nome ?? r?.titulo ?? nested?.name;
  if (typeof label !== 'string') return undefined;
  return typeof r?.number === 'number' ? `#${r.number} ${label}` : label;
};

const describeValue = (value: unknown) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
};

/**
 * GET que devolve o registro afetado por uma escrita: o mesmo caminho
 * (PATCH/DELETE /cards/:id) ou o "pai" (POST /cards/:id/move → GET /cards/:id).
 */
function findLookup(route: RouteInfo, reads: RouteInfo[]) {
  if (route.method === 'GET') return undefined;
  const parts = segments(route.path);
  for (let end = parts.length; end > 0; end--) {
    const candidate = `/${parts.slice(0, end).join('/')}`;
    if (!candidate.split('/').at(-1)?.startsWith(':')) continue;
    const read = reads.find((r) => r.path === candidate);
    if (read) return read;
  }
  return undefined;
}

export interface BuildOptions {
  call: ApiCaller;
  /** Do `dolfinhos.capabilities.json` (gerado e revisado). Perde para o decorador. */
  fileOverrides?: Record<string, CapabilityOverride>;
  /** Da configuração do módulo. Vence o arquivo e o decorador. */
  overrides?: Record<string, CapabilityOverride>;
  /** Avisos de configuração (nome inválido, tipo incoerente...). */
  warn?: (message: string) => void;
}

const MAX_NAME = 64;
const RESERVED_PREFIX = 'transfer_to_';

/** Nome válido para o modelo: letras, números, `_` e `-`, até 64, sem o prefixo das transferências. */
export function safeName(raw: string) {
  let name = raw.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'acao';
  if (name.startsWith(RESERVED_PREFIX)) name = `op_${name}`;
  if (name.length > MAX_NAME) {
    let hash = 0;
    for (const char of raw) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) | 0;
    const suffix = `_${(hash >>> 0).toString(36)}`;
    name = name.slice(0, MAX_NAME - suffix.length) + suffix;
  }
  return name;
}

/** Tipo declarado só vale se for coerente com o verbo: um POST nunca vira leitura, um DELETE é sempre exclusão. */
function coherentKind(route: RouteInfo, declared: CapabilityKind | undefined, warn?: (m: string) => void, name?: string): CapabilityKind {
  const inferred = inferKind(route);
  if (!declared) return inferred;
  if (route.method === 'DELETE' && declared !== 'delete') {
    warn?.(`${name}: DELETE é sempre "delete" (ignorado "${declared}").`);
    return 'delete';
  }
  if (route.method !== 'GET' && declared === 'read') {
    warn?.(`${name}: ${route.method} não pode ser "read" (usado "${inferred}").`);
    return inferred;
  }
  return declared;
}

/** Transforma as rotas descobertas em capacidades (tools) do Dolfinhos. */
export function buildCapabilities(routes: RouteInfo[], options: BuildOptions): DiscoveredCapability[] {
  const used = new Map<string, number>();
  const named = routes.map((route) => {
    let name = safeName(route.meta.name ?? `${snake(route.controller)}_${snake(route.handler)}`);
    const count = used.get(name) ?? 0;
    used.set(name, count + 1);
    if (count > 0) name = safeName(`${name}_${count + 1}`);
    return { name, route };
  });
  const reads = routes.filter((r) => r.method === 'GET');

  const result: DiscoveredCapability[] = [];
  for (const { name, route } of named) {
    const fromFile = options.fileOverrides?.[name] ?? {};
    const fromConfig = options.overrides?.[name] ?? {};
    if (fromFile.ignore || fromConfig.ignore) continue;
    // Precedência: arquivo gerado < decorador no código < configuração do módulo.
    const meta = { ...fromFile, ...route.meta, ...fromConfig };
    const kind = coherentKind(route, meta.kind, options.warn, name);
    const area = areaOf(route.path);
    const lookup = findLookup(route, reads);
    const title = meta.title ?? route.handler.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());

    let tool: DolfinhosTool<NestDolfinhosContext>;
    try {
      tool = defineTool({
      name,
      title,
      description: meta.description ?? `${title} (${route.method} ${route.path}).`,
      kind,
      ...(meta.risk ? { risk: meta.risk } : {}),
      tags: [...new Set([area, ...(meta.tags ?? [])])],
      entity: meta.entity ?? area,
      ...(meta.rules?.length ? { rules: meta.rules } : {}),
      ...(meta.effects?.length ? { effects: meta.effects } : {}),
      ...(meta.examples?.length ? { examples: meta.examples } : {}),
      parameters: inputSchemaOf(route),
      target: (input: Record<string, unknown>) => pathTarget(route.path, input, meta.entity),
      approvalSummary: async (input: Record<string, unknown>, ctx: NestDolfinhosContext) => {
        const target = lookup ? nameOf(await options.call(ctx, 'GET', requestOf(lookup, input)).catch(() => null)) : undefined;
        const data = (input.dados ?? {}) as Record<string, unknown>;
        const changes = Object.entries(data)
          .filter(([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0) && !(v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0))
          .slice(0, 5)
          .map(([k, v]) => `${k}: ${describeValue(v)}`);
        return [title + (target ? ` "${target}"` : ''), changes.join(' · ')].filter(Boolean).join(' — ');
      },
      execute: async (input: Record<string, unknown>, ctx: NestDolfinhosContext, meta) =>
        compact(
          await options.call(
            ctx,
            route.method,
            requestOf(route, input),
            route.bodySchema !== undefined ? input.dados : undefined,
            meta.idempotencyKey ? { 'idempotency-key': meta.idempotencyKey } : undefined,
          ),
        ),
      });
    } catch (error) {
      // Uma rota problemática não pode derrubar a aplicação: fica de fora, com aviso.
      options.warn?.(`${name} (${route.method} ${route.path}) ficou de fora: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    result.push({ name, route, tool, ...(meta.reviewed === false ? { reviewed: false as const } : {}) });
  }
  return result;
}

/** Chama a própria API como o ator do contexto. Erros viram exceção com a mensagem da API. */
export function createApiCaller(baseUrl: () => string): ApiCaller {
  return async (ctx, method, path, body, extra) => {
    const res = await fetch(baseUrl() + path, {
      method,
      headers: { ...extra, ...ctx.credentials, ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 204) return { ok: true };
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok) {
      const raw = data?.message;
      const message = Array.isArray(raw) ? raw.join(' ') : typeof raw === 'string' ? raw : `Erro ${res.status}`;
      const missing = Array.isArray(data?.missing) ? ` Faltam: ${data.missing.join(', ')}.` : '';
      throw new Error(`${message}${missing}`);
    }
    return data;
  };
}
