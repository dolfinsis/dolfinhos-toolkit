import { boardTools, createInMemoryCredentialStore, createModelRouter, createOrchestrator, knowledgeTool, memoryPrompt, processMemoryPrompt, processMemoryTools, rememberTool, type FactSubjects, type MemoryScopes, type ModelProviderDef } from '@dolfinhos/core';
import { DEFAULT_EXCLUDE, openApiTools } from '@dolfinhos/connectors';
import { createPostgresCredentialStore, postgresStores, type PgQueryable } from '@dolfinhos/db-postgres';
import { inMemoryStores, type DolfinhosModuleOptions, type DolfinhosStores, type NestDolfinhosContext } from '@dolfinhos/nestjs';
import { anthropicProvider, deepseekProvider, openaiProvider } from '@dolfinhos/providers';
import { createAuthenticator } from './auth.js';
import type { StandaloneConfig } from './env.js';

type Ctx = NestDolfinhosContext & { tenantId: string | null; userId: string | null };

const ROLE = 'assistente';

export interface StandaloneDeps {
  /** O pool do `pg` (`query` e, para os avisos entre instâncias, `connect`). `null`: tudo em memória. */
  pool: (PgQueryable & { connect?: unknown }) | null;
  /** A especificação OpenAPI da aplicação, já lida. */
  spec: Record<string, any>;
  fetch?: typeof fetch;
  warn?: (message: string) => void;
}

/** Endereço base da API: `APP_BASE_URL`, o `servers[0].url` absoluto da especificação, ou a origem de onde ela veio. */
export function apiBaseUrl(config: StandaloneConfig, spec: Record<string, any>) {
  if (config.app.baseUrl) return config.app.baseUrl;
  const server = spec.servers?.[0]?.url;
  if (typeof server === 'string' && /^https?:\/\//.test(server)) return server;
  return new URL(typeof server === 'string' ? server : '/', config.app.openapiUrl).toString();
}

/**
 * Monta as opções do `DolfinhosModule` para uma aplicação descrita por
 * OpenAPI (Java, .NET, Go, Python…). Cada ação chama a API da aplicação com o
 * Authorization e o cookie da própria pessoa: quem decide o que ela pode
 * fazer continua sendo a aplicação. Bots e agenda usam o token de serviço.
 */
export function standaloneOptions(config: StandaloneConfig, deps: StandaloneDeps): DolfinhosModuleOptions<Ctx> {
  const { pool, spec } = deps;
  const doFetch = deps.fetch ?? fetch;
  const warn = deps.warn ?? ((m: string) => console.warn(`[dolfinhos] ${m}`));
  let warnedNoTenant = false;
  const authenticate = createAuthenticator(config.auth, doFetch);

  const stores: DolfinhosStores = pool ? postgresStores(pool) : inMemoryStores();
  const { settings, knowledge, facts, memoryItems, board, operators } = stores;
  const credentials = config.ai.secret ? (pool ? createPostgresCredentialStore({ client: pool, encryptionKey: config.ai.secret }) : createInMemoryCredentialStore()) : null;

  const providers: Record<string, ModelProviderDef> = { deepseek: deepseekProvider(), anthropic: anthropicProvider(), openai: openaiProvider() };
  const platform = config.ai.platform;
  const models = createModelRouter({
    providers,
    roles: { [ROLE]: { label: 'Assistente e operadores' } },
    credentials,
    settings,
    ...(platform ? { platform: { provider: platform.provider, apiKey: platform.apiKey, models: { [ROLE]: platform.model } } } : {}),
  });

  // Embutido, a aplicação reconhece por aqui as chamadas do próprio motor (ex.: para dispensar o CSRF).
  const callMark: Record<string, string> = config.auth.kind === 'embedded' && config.app.serviceToken ? { 'x-dolfinhos-call': config.app.serviceToken } : {};
  const app = openApiTools<Ctx>({
    spec,
    baseUrl: apiBaseUrl(config, spec),
    fetch: doFetch,
    // O que a pessoa mandou para o Dolfinhos vai para a aplicação: ela confere as permissões.
    headers: (ctx) => ({ ...ctx.credentials, ...callMark }),
    // Login, cadastro, webhooks e health não são ações, igual na descoberta de rotas.
    include: (op) => !DEFAULT_EXCLUDE.some((re) => re.test(op.path)) && (!config.app.readOnly || op.method === 'get') && (!config.app.includeTags.length || op.tags.some((t) => config.app.includeTags.includes(t))),
  });
  if (!app.length) warn('A especificação OpenAPI não gerou nenhuma ação (confira APP_INCLUDE_TAGS e APP_READ_ONLY).');
  if (!config.app.serviceToken) warn('Sem APP_SERVICE_TOKEN: agenda, bots e tarefas de operadores não conseguem chamar a aplicação.');

  // Sobre quem a memória guarda preferências: a própria pessoa.
  const subjects: FactSubjects<Ctx> = ({ ctx }) => (ctx.userId ? { eu: { type: 'user', id: String(ctx.userId) } } : ({} as Record<string, never>));
  const scopes: MemoryScopes<Ctx> = ({ ctx }) => (ctx.userId ? { voce: { type: 'user', id: String(ctx.userId) } } : ({} as Record<string, never>));
  const model = ({ ctx }: { ctx: Ctx }) => models.model(ctx.tenantId, ROLE);

  return {
    context: async (req: { headers: Record<string, string | string[] | undefined> }) => {
      const who = await authenticate(req.headers);
      if (!who) return null;
      if (who.tenantId === null && !warnedNoTenant) {
        warnedNoTenant = true;
        warn(
          'Usuário sem empresa: todos os que chegam assim dividem regras, memória e aprovações. Se a aplicação atende várias empresas, ' +
            (config.auth.kind === 'embedded' ? 'devolva a empresa ao identificar o usuário.' : 'informe AUTH_CLAIM_TENANT.'),
        );
      }
      return {
        actor: { type: 'user', id: who.userId, tenantId: who.tenantId, roles: who.roles },
        tenantId: who.tenantId,
        userId: who.userId,
      } as Ctx;
    },
    canManage: (ctx) => ((ctx.actor as { roles?: string[] } | undefined)?.roles ?? []).some((r) => config.adminRoles.includes(r)),
    serviceContext: ({ tenantId, actor, channel }) => ({
      actor: { ...actor, tenantId },
      tenantId,
      userId: null,
      channel,
      // A aplicação só deve aceitar o cabeçalho da empresa junto com o token de serviço.
      credentials: config.app.serviceToken
        ? { authorization: `Bearer ${config.app.serviceToken}`, ...(tenantId ? { [config.app.tenantHeader]: tenantId } : {}) }
        : {},
    }),
    pod: () =>
      createOrchestrator<Ctx>({
        name: 'Assistente',
        capabilities: [
          ...app,
          knowledgeTool({ store: knowledge, audience: 'internal' }),
          rememberTool({ store: facts, subjects }),
          ...processMemoryTools({ store: memoryItems, scopes }),
          ...boardTools({ store: board }),
        ],
        delegation: 'auto',
        orchestratorCapabilities: [{ kinds: ['read'] }, { names: ['lembrar'] }],
        model,
        operators: { store: operators },
        instructions: async ({ ctx, screen }) =>
          `Você ajuda o usuário a usar ${config.app.description ?? spec.info?.title ?? 'a aplicação'}. Use as ferramentas para consultar e agir; não invente dados.` +
          (await processMemoryPrompt({ store: memoryItems, ctx, screen, scopes })),
        systemPrompt: ({ ctx, screen }) => memoryPrompt({ store: facts, ctx, screen, subjects }),
      }),
    policies: [{ match: { capability: 'lembrar' }, mode: 'auto', description: 'Guardar uma preferência não precisa de aprovação.' }],
    // Não há rotas Nest para descobrir: as ações vêm do OpenAPI.
    capabilitiesFile: false,
    forwardHeaders: ['authorization', 'cookie'],
    ...stores,
    episodes: true,
    models,
    ...(credentials ? { credentials: { store: credentials } } : {}),
  };
}
