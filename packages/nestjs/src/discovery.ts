import 'reflect-metadata';
import type { DiscoveryService, MetadataScanner } from '@nestjs/core';
import { readSchema, schemaOfApiBody, schemaOfClass, schemaOfPrimitive } from './dto.js';
import { AI_CAPABILITY, AI_IGNORE, type AiCapabilityOptions } from './decorators.js';
import { z } from 'zod';

// Chaves de metadados do @nestjs/common (estáveis desde o Nest 8).
const PATH_METADATA = 'path';
const METHOD_METADATA = 'method';
const ROUTE_ARGS_METADATA = '__routeArguments__';
const SSE_METADATA = '__sse__';
const VERSION_METADATA = '__version__';
const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'ALL', 'OPTIONS', 'HEAD', 'SEARCH'] as const;
// RouteParamtypes do @nestjs/common.
const ParamType = { BODY: 3, QUERY: 4, PARAM: 5, FILE: 8, FILES: 9, RAW_BODY: 12 } as const;

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Uma rota da aplicação, como a descoberta enxerga. */
export interface RouteInfo {
  /** `PipesController` */
  controller: string;
  /** `moveCard` */
  handler: string;
  method: HttpMethod;
  /** Caminho completo com parâmetros `:nome` (`/cards/:id/move`). */
  path: string;
  /** Schema (Standard Schema/Zod) de cada parâmetro de caminho, quando declarado. */
  params: Record<string, unknown>;
  /** Schema da query inteira (`@Query({ schema })` ou o DTO). */
  querySchema?: unknown;
  /** Campos de query declarados um a um (`@Query('q')`), com schema quando houver. */
  queryFields: Record<string, unknown>;
  /** Schema do corpo (`@Body({ schema })` ou o DTO); `null` quando há corpo e não dá para saber os campos. */
  bodySchema?: unknown;
  /** O que a rota recebe e a IA não enxerga: os campos do corpo, os filtros da query ou os dois. */
  unreadable?: Array<'body' | 'query'>;
  meta: AiCapabilityOptions;
}

export interface DiscoveryOptions {
  /** Prefixo global (`app.setGlobalPrefix`). */
  globalPrefix?: string;
  /** Rotas públicas (sem login) ficam de fora. Por padrão, reconhece metadados com "public" no nome. */
  isPublic?: (metadataKeys: unknown[]) => boolean;
  /** Controllers a ignorar (ex.: o do próprio Dolfinhos). */
  skip?: Function[];
  /** Versionamento por URI (`app.enableVersioning({ type: VersioningType.URI })`): prefixo da versão, padrão `v`. */
  uriVersioning?: { prefix?: string; defaultVersion?: string };
  /** Só expõe as rotas aceitas (modo lista permitida). */
  include?: (route: RouteInfo) => boolean;
  warn?: (message: string) => void;
}

const defaultIsPublic = (keys: unknown[]) =>
  keys.some((key) => {
    const name = typeof key === 'symbol' ? (key.description ?? '') : String(key);
    return /(^|[:_-])public$/i.test(name) || /^is_?public$/i.test(name);
  });

const asArray = (value: unknown): string[] => (Array.isArray(value) ? value : value === undefined ? [''] : [String(value)]);

function versionSegment(handler: Function, metatype: Function, versioning: DiscoveryOptions['uriVersioning']) {
  if (!versioning) return '';
  const raw = Reflect.getMetadata(VERSION_METADATA, handler) ?? Reflect.getMetadata(VERSION_METADATA, metatype) ?? versioning.defaultVersion;
  const version = Array.isArray(raw) ? raw[0] : raw;
  // VERSION_NEUTRAL é um símbolo: a rota responde sem versão no caminho.
  return typeof version === 'string' || typeof version === 'number' ? `${versioning.prefix ?? 'v'}${version}` : '';
}

export function joinPath(...parts: string[]) {
  const joined = parts
    .flatMap((p) => p.split('/'))
    .filter(Boolean)
    .join('/');
  return `/${joined}`;
}

/** Lê as rotas de todos os controllers registrados. */
export function discoverRoutes(discovery: DiscoveryService, scanner: MetadataScanner, options: DiscoveryOptions = {}): RouteInfo[] {
  const isPublic = options.isPublic ?? defaultIsPublic;
  const routes: RouteInfo[] = [];

  for (const wrapper of discovery.getControllers()) {
    const metatype = wrapper.metatype as (Function & { prototype: Record<string, unknown> }) | undefined;
    if (!metatype || options.skip?.includes(metatype)) continue;
    if (Reflect.getMetadata(AI_IGNORE, metatype)) continue;
    const classPublic = isPublic(Reflect.getMetadataKeys(metatype));

    for (const handlerName of scanner.getAllMethodNames(metatype.prototype)) {
      const handler = metatype.prototype[handlerName] as Function;
      const methodIndex = Reflect.getMetadata(METHOD_METADATA, handler) as number | undefined;
      if (methodIndex === undefined) continue;
      const method = METHODS[methodIndex];
      if (method !== 'GET' && method !== 'POST' && method !== 'PUT' && method !== 'PATCH' && method !== 'DELETE') continue;
      if (Reflect.getMetadata(SSE_METADATA, handler)) continue;
      if (Reflect.getMetadata(AI_IGNORE, handler)) continue;
      if (classPublic || isPublic(Reflect.getMetadataKeys(handler))) continue;

      const args = (Reflect.getMetadata(ROUTE_ARGS_METADATA, metatype, handlerName) ?? {}) as Record<string, { index: number; data?: unknown; schema?: unknown }>;
      const types = (Reflect.getMetadata('design:paramtypes', metatype.prototype, handlerName) ?? []) as unknown[];
      const params: Record<string, unknown> = {};
      const queryFields: Record<string, unknown> = {};
      let querySchema: unknown;
      const bodyFields: Record<string, z.ZodType> = {};
      const unreadable = new Set<'body' | 'query'>();
      let bodySchema: unknown;
      let unsupported = false;
      for (const [key, arg] of Object.entries(args)) {
        const type = Number(key.split(':')[0]);
        if (type === ParamType.FILE || type === ParamType.FILES || type === ParamType.RAW_BODY) unsupported = true;
        const declared = types[arg.index];
        if (type === ParamType.BODY) {
          if (typeof arg.data === 'string') {
            // `@Body('titulo') titulo: string`: um campo do corpo.
            bodyFields[arg.data] = readSchema(arg.schema) ?? schemaOfClass(declared) ?? (declared === Array ? z.array(z.any()) : (schemaOfPrimitive(declared) ?? z.any()));
          } else {
            const schema = readSchema(arg.schema) ?? (declared === Array ? undefined : schemaOfClass(declared)) ?? schemaOfApiBody(handler);
            if (!schema) unreadable.add('body');
            bodySchema = schema ?? (declared === Array ? z.array(z.any()) : null);
          }
        }
        if (type === ParamType.PARAM && typeof arg.data === 'string') params[arg.data] = arg.schema;
        if (type === ParamType.QUERY) {
          if (typeof arg.data === 'string') queryFields[arg.data] = readSchema(arg.schema) ?? schemaOfPrimitive(declared);
          else {
            const schema = readSchema(arg.schema) ?? schemaOfClass(declared);
            if (schema instanceof z.ZodObject) querySchema = schema;
            else unreadable.add('query');
          }
        }
      }
      if (bodySchema === undefined && Object.keys(bodyFields).length) bodySchema = z.object(bodyFields).partial();
      if (unsupported) continue; // upload de arquivo não cabe numa chamada de tool

      const meta = { ...(Reflect.getMetadata(AI_CAPABILITY, handler) as AiCapabilityOptions | undefined) };
      const version = versionSegment(handler, metatype, options.uriVersioning);
      for (const classPath of asArray(Reflect.getMetadata(PATH_METADATA, metatype))) {
        for (const methodPath of asArray(Reflect.getMetadata(PATH_METADATA, handler))) {
          const path = joinPath(options.globalPrefix ?? '', version, classPath, methodPath);
          if (/[*?(]/.test(path)) {
            options.warn?.(`${metatype.name}.${handlerName} (${method} ${path}) ficou de fora: caminho com curinga ou parâmetro opcional.`);
            continue;
          }
          const route: RouteInfo = {
            controller: metatype.name,
            handler: handlerName,
            method,
            path,
            params,
            queryFields,
            ...(querySchema ? { querySchema } : {}),
            ...(bodySchema !== undefined ? { bodySchema } : {}),
            ...(unreadable.size ? { unreadable: [...unreadable] } : {}),
            meta,
          };
          if (options.include && !options.include(route)) continue;
          routes.push(route);
        }
      }
    }
  }
  return routes;
}
