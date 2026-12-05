import { boardTools, connectorTools, createModelRouter, createOrchestrator, createPod, knowledgeTool, memoryPrompt, processMemoryPrompt, processMemoryTools, rememberTool, type FactSubjects, type MemoryScopes, type ModelProviderDef } from '@dolfinhos/core';
import { builtinConnectors, openApiTools } from '@dolfinhos/connectors';
import {
  createPostgresAdapter,
  createPostgresAuditStore,
  createPostgresCatalogStore,
  createPostgresCredentialStore,
  createPostgresEventBus,
  createPostgresFactStore,
  createPostgresJobQueue,
  createPostgresKnowledgeStore,
  createPostgresMemoryItemStore,
  createPostgresOperatorStore,
  createPostgresReportStore,
  createPostgresSettingsStore,
  createPostgresTaskStore,
  createPostgresUsageStore,
  type PgQueryable,
} from '@dolfinhos/db-postgres';
import type { DolfinhosModuleOptions, NestDolfinhosContext } from '@dolfinhos/nestjs';
import { anthropicProvider, deepseekProvider, openaiProvider } from '@dolfinhos/providers';
import { createAuthenticator } from './auth.js';
import type { StandaloneConfig } from './env.js';

type Ctx = NestDolfinhosContext & { tenantId: string | null; userId: string | null };

const ROLE = 'assistente';

export interface StandaloneDeps {
  /** O pool do `pg` (`query` e, para os avisos entre instâncias, `connect`). */
  pool: PgQueryable & { connect?: unknown };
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
  const authenticate = createAuthenticator(config.auth, doFetch);

  const settings = createPostgresSettingsStore({ client: pool });
  const knowledge = createPostgresKnowledgeStore({ client: pool });
  const facts = createPostgresFactStore({ client: pool });
  const memoryItems = createPostgresMemoryItemStore({ client: pool });
  const board = createPostgresTaskStore({ client: pool });
  const operators = createPostgresOperatorStore({ client: pool });
  const credentials = config.ai.secret ? createPostgresCredentialStore({ client: pool, encryptionKey: config.ai.secret }) : null;

  // Conectores que cada empresa liga no Studio (precisam do cofre: DOLFINHOS_SECRET).
  const connectors = credentials ? builtinConnectors<Ctx>({ fetch: doFetch }) : [];

  const providers: Record<string, ModelProviderDef> = { deepseek: deepseekProvider(), anthropic: anthropicProvider(), openai: openaiProvider() };
  const platform = config.ai.platform;
  const models = createModelRouter({
    providers,
    roles: { [ROLE]: { label: 'Assistente e operadores' } },
    credentials,
    settings,
    ...(platform ? { platform: { provider: platform.provider, apiKey: platform.apiKey, models: { [ROLE]: platform.model } } } : {}),
  });

  const app = openApiTools<Ctx>({
    spec,
    baseUrl: apiBaseUrl(config, spec),
    fetch: doFetch,
    // O que a pessoa mandou para o Dolfinhos vai para a aplicação: ela confere as permissões.
    headers: (ctx) => ({ ...ctx.credentials }),
    include: (op) => (!config.app.readOnly || op.method === 'get') && (!config.app.includeTags.length || op.tags.some((t) => config.app.includeTags.includes(t))),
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
          ...(credentials ? connectorTools(connectors, credentials) : []),
        ],
        orchestratorCapabilities: [{ kinds: ['read'] }, { names: ['lembrar'] }],
        model,
        operators: { store: operators },
        instructions: async ({ ctx, screen }) =>
          `Você ajuda o usuário a usar ${config.app.description ?? spec.info?.title ?? 'a aplicação'}. Use as ferramentas para consultar e agir; não invente dados.` +
          (await processMemoryPrompt({ store: memoryItems, ctx, screen, scopes })),
        systemPrompt: ({ ctx, screen }) => memoryPrompt({ store: facts, ctx, screen, subjects }),
      }),
    // Quem escreve de fora (WhatsApp, e-mail) fala com este bot, não com o assistente interno:
    // ele só consulta o que a empresa marcou para clientes na base de conhecimento.
    pods: () => ({
      atendimento: createPod<Ctx>({
        name: 'Atendimento',
        entryAgentId: 'atendimento',
        agents: [
          {
            id: 'atendimento',
            name: 'Atendimento',
            model,
            tools: [knowledgeTool({ store: knowledge, audience: 'all' })],
            systemPrompt:
              `Você atende clientes de ${config.app.description ?? spec.info?.title ?? 'uma empresa'} por mensagem. Responda curto, com educação, só com o que estiver na base de conhecimento. ` +
              'Sem a resposta, diga que alguém da equipe vai retornar. Nunca invente prazos, preços nem dados de pedidos.',
          },
        ],
      }),
    }),
    inboundPod: 'atendimento',
    policies: [{ match: { capability: 'lembrar' }, mode: 'auto', description: 'Guardar uma preferência não precisa de aprovação.' }],
    // Não há rotas Nest para descobrir: as ações vêm do OpenAPI.
    capabilitiesFile: false,
    forwardHeaders: ['authorization', 'cookie'],
    memory: createPostgresAdapter({ client: pool, table: 'dolfinhos.sessions' }),
    settings,
    audit: createPostgresAuditStore({ client: pool }),
    usage: createPostgresUsageStore({ client: pool }),
    knowledge,
    facts,
    memoryItems,
    episodes: true,
    queue: createPostgresJobQueue({ client: pool }),
    ...(typeof pool.connect === 'function' ? { bus: createPostgresEventBus({ client: pool as any }) } : {}),
    board,
    operators,
    reports: createPostgresReportStore({ client: pool }),
    catalog: createPostgresCatalogStore({ client: pool }),
    models,
    ...(credentials ? { credentials: { store: credentials }, connectors } : {}),
  };
}
