import { defineTool, pathTarget, redactSecrets, type CapabilityKind, type DolfinhosTool, type RiskLevel, type ServerContext } from '@dolfinhos/core';
import { z } from 'zod';
import { resolveRef, untrusted, zodFromJsonSchema } from './schema.js';

type Spec = Record<string, any>;

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
type Method = (typeof METHODS)[number];

/** Como no NestJS: o verbo diz o tipo da ação. */
const KIND: Record<Method, CapabilityKind> = { get: 'read', post: 'create', put: 'update', patch: 'update', delete: 'delete' };

export interface OpenApiOperation {
  method: Method;
  path: string;
  operationId?: string;
  summary?: string;
  tags: string[];
}

export interface OpenApiToolsOptions<TCtx extends object> {
  /** Especificação OpenAPI 3 já lida (objeto JSON). */
  spec: Spec;
  /** Endereço base da API. Padrão: o primeiro `servers[].url` da especificação. */
  baseUrl?: string;
  /** Cabeçalhos de cada chamada, por empresa (ex.: a chave guardada no cofre de credenciais). */
  headers?: (ctx: TCtx) => Record<string, string> | Promise<Record<string, string>>;
  /** Prefixo do nome das ferramentas (ex.: `gtm_`). */
  prefix?: string;
  /** Só as operações que passarem aqui (ex.: só leitura no começo). */
  include?: (operation: OpenApiOperation) => boolean;
  /** Etiquetas extras em todas as capacidades (ex.: `['marketing']`). As tags da especificação também entram. */
  tags?: string[];
  /** Ajuste de tipo e risco por operação, quando o verbo não diz tudo (ex.: um POST que só consulta). */
  classify?: (operation: OpenApiOperation) => { kind?: CapabilityKind; risk?: RiskLevel } | undefined;
  /** Nome legível da API, usado nos avisos de conteúdo externo. Padrão: `info.title`. */
  label?: string;
  /** Padrão: 30 s. */
  timeoutMs?: number;
  /** Tamanho máximo da resposta entregue ao modelo. Padrão: 20 000 caracteres. */
  maxChars?: number;
  fetch?: typeof fetch;
}

/** Contexto de negócio do `x-dolfinhos`: só listas de texto, com tamanho limitado. */
function contextOf(marked: { rules?: unknown; effects?: unknown; examples?: unknown }) {
  const out: { rules?: string[]; effects?: string[]; examples?: string[] } = {};
  for (const key of ['rules', 'effects', 'examples'] as const) {
    const value = marked[key];
    const items = Array.isArray(value) ? value.filter((i): i is string => typeof i === 'string' && i.trim() !== '').slice(0, 10).map((i) => i.slice(0, 300)) : [];
    if (items.length) out[key] = items;
  }
  return out;
}

const toolName = (prefix: string, op: OpenApiOperation) =>
  (prefix + (op.operationId ?? `${op.method}_${op.path}`))
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 64);

/** Cabeçalhos que não são do modelo preencher: login, empresa e os que esta camada já manda. */
const NOT_A_PARAMETER = /^(authorization|cookie|accept|content-type|idempotency-key|x-tenant-id|x-xsrf-token|x-csrf-?token|x-dolfinhos-.*)$/i;

/**
 * Transforma cada operação de uma API OpenAPI em uma capacidade governada:
 * o tipo vem do verbo (GET consulta, DELETE exclui…), então as regras de
 * aprovação da empresa já valem. Serve para sistemas financeiros, ERPs, a API
 * do Google Tag Manager e qualquer API com especificação.
 */
export function openApiTools<TCtx extends object = ServerContext>(options: OpenApiToolsOptions<TCtx>): DolfinhosTool<TCtx>[] {
  const { spec } = options;
  const base = (options.baseUrl ?? spec.servers?.[0]?.url ?? '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) throw new Error('Informe `baseUrl` (a especificação não traz um endereço absoluto em `servers`).');
  const doFetch = options.fetch ?? fetch;
  const label = options.label ?? spec.info?.title ?? 'uma API externa';
  const maxChars = options.maxChars ?? 20_000;
  const tools: DolfinhosTool<TCtx>[] = [];
  const used = new Set<string>();

  for (const [path, item] of Object.entries<Spec>(spec.paths ?? {})) {
    const shared: Spec[] = item.parameters ?? [];
    for (const method of METHODS) {
      const raw = item[method];
      if (!raw) continue;
      const operation: OpenApiOperation = { method, path, operationId: raw.operationId, summary: raw.summary, tags: raw.tags ?? [] };
      if (options.include && !options.include(operation)) continue;
      // `x-dolfinhos` (da descoberta ou escrito à mão na especificação): tipo, risco, esconder e contexto de negócio.
      const marked = (raw['x-dolfinhos'] ?? {}) as { kind?: CapabilityKind; risk?: RiskLevel; ignore?: boolean; rules?: unknown; effects?: unknown; examples?: unknown };
      if (marked.ignore) continue;

      let name = toolName(options.prefix ?? '', operation);
      for (let n = 2; used.has(name); n++) name = `${name.slice(0, 60)}_${n}`;
      used.add(name);

      // Parâmetros da operação valem mais que os do caminho (mesmo nome e lugar).
      const params = new Map<string, Spec>();
      for (const p of [...shared, ...(raw.parameters ?? [])].map((p: Spec) => resolveRef(spec, p))) if (p.in !== 'cookie' && !(p.in === 'header' && NOT_A_PARAMETER.test(p.name))) params.set(`${p.in}:${p.name}`, p);

      const shape: Record<string, z.ZodType> = {};
      for (const p of params.values()) {
        const field = zodFromJsonSchema({ ...resolveRef(spec, p.schema), ...(p.description ? { description: p.description } : {}) }, spec);
        shape[p.name] = p.required || p.in === 'path' ? field : field.optional();
      }
      const body = resolveRef(spec, raw.requestBody);
      const json = body.content?.['application/json']?.schema;
      if (json) shape.body = body.required ? zodFromJsonSchema(json, spec) : zodFromJsonSchema(json, spec).optional();

      const verdict = options.classify?.(operation) ?? { ...(marked.kind ? { kind: marked.kind } : {}), ...(marked.risk ? { risk: marked.risk } : {}) };
      const kind = verdict.kind ?? KIND[method];
      const description = [raw.summary, raw.description].filter(Boolean).join('. ').slice(0, 1000) || `${method.toUpperCase()} ${path}`;

      tools.push(
        defineTool({
          name,
          title: (raw.summary ?? `${method.toUpperCase()} ${path}`).slice(0, 80),
          description,
          kind,
          ...(verdict.risk ? { risk: verdict.risk } : {}),
          tags: [...new Set([...(options.tags ?? []), ...operation.tags])],
          ...contextOf(marked),
          parameters: z.object(shape),
          target: (input: Record<string, unknown>) => pathTarget(path, input),
          async execute(input: Record<string, any>, ctx: TCtx, meta) {
            let url = base + path.replace(/\{([^}]+)\}/g, (_, key: string) => encodeURIComponent(String(input[key] ?? '')));
            const query = new URLSearchParams();
            const headers: Record<string, string> = { accept: 'application/json' };
            for (const p of params.values()) {
              const value = input[p.name];
              if (value === undefined || value === null) continue;
              if (p.in === 'query') for (const v of Array.isArray(value) ? value : [value]) query.append(p.name, typeof v === 'object' ? JSON.stringify(v) : String(v));
              if (p.in === 'header') headers[p.name.toLowerCase()] = String(value);
            }
            if (query.size) url += `?${query}`;
            if (input.body !== undefined) headers['content-type'] = 'application/json';
            if (meta.idempotencyKey) headers['idempotency-key'] = meta.idempotencyKey;
            const signal = meta.abortSignal ? AbortSignal.any([meta.abortSignal, AbortSignal.timeout(options.timeoutMs ?? 30_000)]) : AbortSignal.timeout(options.timeoutMs ?? 30_000);
            // Em minúsculas, os da aplicação substituem o que o modelo mandou (`X-Tenant-Id` e `x-tenant-id` são o mesmo).
            for (const [key, value] of Object.entries(options.headers ? await options.headers(ctx) : {})) headers[key.toLowerCase()] = value;
            const res = await doFetch(url, {
              method: method.toUpperCase(),
              headers,
              ...(input.body !== undefined ? { body: JSON.stringify(input.body) } : {}),
              signal,
              redirect: 'error',
            });
            const text = await res.text();
            let data: unknown = text.slice(0, maxChars);
            try {
              data = JSON.parse(text);
              if (text.length > maxChars) data = text.slice(0, maxChars);
            } catch {
              // texto puro
            }
            if (!res.ok) throw new Error(redactSecrets(`${label} respondeu ${res.status}: ${typeof data === 'string' ? data.slice(0, 500) : JSON.stringify(data).slice(0, 500)}`));
            return untrusted(label, data);
          },
        }),
      );
    }
  }
  return tools;
}
