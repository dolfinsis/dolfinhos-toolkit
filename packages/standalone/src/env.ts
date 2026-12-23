import { z } from 'zod';
import type { AuthConfig } from './auth.js';

const csv = z
  .string()
  .optional()
  .transform((v) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : []));
const flag = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');
const url = (name: string) => z.url({ protocol: /^https?$/, error: `${name} precisa ser um endereço http(s) completo.` });

const schema = z
  .object({
    DATABASE_URL: z.string({ error: 'Informe o endereço do Postgres.' }).min(1, 'Informe o endereço do Postgres.'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),

    APP_OPENAPI_URL: url('APP_OPENAPI_URL (o endereço do OpenAPI da aplicação, ex.: http://app:8080/v3/api-docs)'),
    APP_BASE_URL: url('APP_BASE_URL').optional(),
    APP_SERVICE_TOKEN: z.string().min(1).optional(),
    APP_TENANT_HEADER: z.string().regex(/^[a-zA-Z0-9-]+$/).default('x-tenant-id'),
    APP_INCLUDE_TAGS: csv,
    APP_READ_ONLY: flag,
    APP_DESCRIPTION: z.string().max(500).optional(),

    AUTH_JWT_SECRET: z.string().min(32, 'AUTH_JWT_SECRET precisa de pelo menos 32 caracteres.').optional(),
    AUTH_JWKS_URL: url('AUTH_JWKS_URL').optional(),
    AUTH_INTROSPECT_URL: url('AUTH_INTROSPECT_URL').optional(),
    AUTH_ISSUER: z.string().optional(),
    AUTH_AUDIENCE: z.string().optional(),
    AUTH_CLAIM_USER: z.string().default('sub'),
    AUTH_CLAIM_TENANT: z.string().default('tenant_id'),
    AUTH_CLAIM_ROLES: z.string().default('roles'),
    ADMIN_ROLES: csv.transform((v) => (v.length ? v : ['ADMIN'])),
    CORS_ORIGINS: csv,
    STUDIO_ENABLED: z.enum(['true', 'false', '1', '0', '']).optional().transform((v) => v !== 'false' && v !== '0'),
    APP_PUBLIC_URL: url('APP_PUBLIC_URL').optional(),

    AI_PROVIDER: z.enum(['deepseek', 'anthropic', 'openai']).optional(),
    AI_API_KEY: z.string().min(1).optional(),
    AI_MODEL: z.string().min(1).optional(),
    /** Só os pacotes Python e Java usam: liga o modo embutido. */
    DOLFINHOS_EMBEDDED_SECRET: z.string().min(32).optional(),
    DOLFINHOS_SECRET: z.string().min(32, 'DOLFINHOS_SECRET precisa de pelo menos 32 caracteres (openssl rand -base64 32).').optional(),
  });

/** No modo embutido, a aplicação entrega o OpenAPI pela entrada padrão e o banco é opcional. */
const embeddedSchema = schema.partial({ DATABASE_URL: true, APP_OPENAPI_URL: true }).required({ APP_BASE_URL: true });

/** Combinações que dependem de mais de uma variável (conferidas mesmo se outras faltarem). */
function crossCheck(env: Record<string, string | undefined>) {
  const problems: string[] = [];
  const auth = [env.AUTH_JWT_SECRET, env.AUTH_JWKS_URL, env.AUTH_INTROSPECT_URL].filter(Boolean).length;
  if (!env.DOLFINHOS_EMBEDDED_SECRET && auth !== 1) problems.push('Configure um (e só um) jeito de identificar o usuário: AUTH_JWT_SECRET, AUTH_JWKS_URL ou AUTH_INTROSPECT_URL.');
  const platform = [env.AI_PROVIDER, env.AI_API_KEY, env.AI_MODEL].filter(Boolean).length;
  if (platform && platform !== 3) problems.push('Para a chave da plataforma, informe AI_PROVIDER, AI_API_KEY e AI_MODEL juntos.');
  if (!platform && !env.DOLFINHOS_SECRET) {
    problems.push('Sem modelo: informe AI_PROVIDER, AI_API_KEY e AI_MODEL, ou DOLFINHOS_SECRET para cada empresa cadastrar a própria chave no Studio.');
  }
  return problems;
}

export interface StandaloneConfig {
  /** `null` só no modo embutido: tudo em memória. */
  databaseUrl: string | null;
  port: number;
  app: {
    openapiUrl: string;
    baseUrl?: string;
    serviceToken?: string;
    tenantHeader: string;
    includeTags: string[];
    readOnly: boolean;
    description?: string;
  };
  auth: AuthConfig;
  adminRoles: string[];
  corsOrigins: string[];
  /** Página do Studio em /studio, e o endereço da aplicação para o botão de voltar. */
  studio: { enabled: boolean; appUrl?: string };
  ai: { platform: { provider: 'deepseek' | 'anthropic' | 'openai'; apiKey: string; model: string } | null; secret?: string };
}

/** Lê e confere o ambiente. Lança um erro com tudo o que falta, de uma vez. */
export function readConfig(env: Record<string, string | undefined> = process.env): StandaloneConfig {
  const parsed = (env.DOLFINHOS_EMBEDDED_SECRET ? embeddedSchema : schema).safeParse(env);
  const problems = [...(parsed.success ? [] : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)), ...crossCheck(env)];
  if (!parsed.success || problems.length) throw new Error(`Configuração do Dolfinhos incompleta:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  const e = parsed.data;
  const claims = { user: e.AUTH_CLAIM_USER, tenant: e.AUTH_CLAIM_TENANT, roles: e.AUTH_CLAIM_ROLES, ...(env.AUTH_CLAIM_TENANT ? { requireTenant: true } : {}) };
  return {
    databaseUrl: e.DATABASE_URL ?? null,
    port: e.DOLFINHOS_EMBEDDED_SECRET ? 0 : e.PORT,
    app: {
      openapiUrl: e.APP_OPENAPI_URL ?? e.APP_BASE_URL!,
      ...(e.APP_BASE_URL ? { baseUrl: e.APP_BASE_URL } : {}),
      ...(e.APP_SERVICE_TOKEN ? { serviceToken: e.APP_SERVICE_TOKEN } : {}),
      tenantHeader: e.APP_TENANT_HEADER.toLowerCase(),
      includeTags: e.APP_INCLUDE_TAGS,
      readOnly: e.APP_READ_ONLY,
      ...(e.APP_DESCRIPTION ? { description: e.APP_DESCRIPTION } : {}),
    },
    auth: e.DOLFINHOS_EMBEDDED_SECRET
      ? { kind: 'embedded', secret: e.DOLFINHOS_EMBEDDED_SECRET }
      : e.AUTH_INTROSPECT_URL
      ? { kind: 'introspect', url: e.AUTH_INTROSPECT_URL, claims }
      : {
          kind: 'jwt',
          ...(e.AUTH_JWT_SECRET ? { secret: e.AUTH_JWT_SECRET } : {}),
          ...(e.AUTH_JWKS_URL ? { jwksUrl: e.AUTH_JWKS_URL } : {}),
          ...(e.AUTH_ISSUER ? { issuer: e.AUTH_ISSUER } : {}),
          ...(e.AUTH_AUDIENCE ? { audience: e.AUTH_AUDIENCE } : {}),
          claims,
        },
    adminRoles: e.ADMIN_ROLES,
    corsOrigins: e.CORS_ORIGINS,
    studio: { enabled: e.STUDIO_ENABLED, ...(e.APP_PUBLIC_URL ? { appUrl: e.APP_PUBLIC_URL } : {}) },
    ai: {
      platform: e.AI_PROVIDER && e.AI_API_KEY && e.AI_MODEL ? { provider: e.AI_PROVIDER, apiKey: e.AI_API_KEY, model: e.AI_MODEL } : null,
      ...(e.DOLFINHOS_SECRET ? { secret: e.DOLFINHOS_SECRET } : {}),
    },
  };
}
