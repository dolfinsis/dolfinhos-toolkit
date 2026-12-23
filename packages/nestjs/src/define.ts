import {
  boardTools,
  createInMemoryAdapter,
  createInMemoryAuditStore,
  createInMemoryCatalogStore,
  createInMemoryEventBus,
  createInMemoryFactStore,
  createInMemoryJobQueue,
  createInMemoryKnowledgeStore,
  createInMemoryMemoryItemStore,
  createInMemoryOperatorStore,
  createInMemoryReportStore,
  createInMemorySettingsStore,
  createInMemoryTaskStore,
  createInMemoryUsageStore,
  createOrchestrator,
  knowledgeTool,
  memoryPrompt,
  processMemoryPrompt,
  processMemoryTools,
  rememberTool,
  type AuditStore,
  type CatalogStore,
  type DolfinhosTool,
  type EventBus,
  type FactStore,
  type FactSubjects,
  type JobQueue,
  type KnowledgeStore,
  type MemoryAdapter,
  type MemoryItemStore,
  type MemoryScopes,
  type OperatorStore,
  type ReportStore,
  type Resolvable,
  type SettingsStore,
  type TaskStore,
  type UsageStore,
} from '@dolfinhos/core';
import type { LanguageModel } from 'ai';
import type { NestDolfinhosContext } from './capabilities.js';
import type { DolfinhosModuleOptions } from './module.js';

/** Onde o Dolfinhos guarda conversas, regras, auditoria, memória e trabalhos. */
export interface DolfinhosStores {
  memory: MemoryAdapter;
  settings: SettingsStore;
  audit: AuditStore;
  usage: UsageStore;
  knowledge: KnowledgeStore;
  facts: FactStore;
  memoryItems: MemoryItemStore;
  queue: JobQueue;
  board: TaskStore;
  operators: OperatorStore;
  reports: ReportStore;
  catalog: CatalogStore;
  /** Avisos entre instâncias. Sem ele, só este processo. */
  bus?: EventBus;
}

/** Tudo em memória: para experimentar. Some ao reiniciar e não serve para mais de uma instância. */
export function inMemoryStores(): DolfinhosStores {
  return {
    memory: createInMemoryAdapter(),
    settings: createInMemorySettingsStore(),
    audit: createInMemoryAuditStore(),
    usage: createInMemoryUsageStore(),
    knowledge: createInMemoryKnowledgeStore(),
    facts: createInMemoryFactStore(),
    memoryItems: createInMemoryMemoryItemStore(),
    queue: createInMemoryJobQueue(),
    board: createInMemoryTaskStore(),
    operators: createInMemoryOperatorStore(),
    reports: createInMemoryReportStore(),
    catalog: createInMemoryCatalogStore(),
    bus: createInMemoryEventBus(),
  };
}

type Ctx = NestDolfinhosContext & { tenantId?: string | null; userId?: string | number | null };

export interface DefineDolfinhosOptions<TCtx extends Ctx> extends Omit<Partial<DolfinhosModuleOptions<TCtx>>, 'context'> {
  /** Quem está pedindo, a partir da requisição já autenticada (`null` responde 401). */
  context: DolfinhosModuleOptions<TCtx>['context'];
  /** Modelo do assistente e dos operadores. Pode depender do pedido. */
  model: Resolvable<LanguageModel, TCtx>;
  /** Nome da aplicação, nas instruções do assistente. */
  appName?: string;
  /** Instruções extras para o assistente (vocabulário, tom, o que evitar). */
  instructions?: string;
  /** Ações próprias, além das rotas descobertas. */
  tools?: DolfinhosTool<TCtx>[];
  /**
   * `auto` (padrão): um assistente só, com todas as ações, e a delegação fica
   * para os operadores cadastrados ou catálogos com mais de 40 ações.
   * `always`: toda alteração passa por um especialista criado na hora.
   */
  delegation?: 'always' | 'auto';
  /** Armazenamento. Padrão: tudo em memória (some ao reiniciar). Em produção: `postgresStores(pool)` de `dolfinhos`. */
  stores?: DolfinhosStores;
  /** Papéis que administram a IA (regras, auditoria, operadores). Padrão: `['ADMIN']`. Use `canManage` para outra regra. */
  adminRoles?: string[];
}

let warned = false;

/**
 * Configuração completa a partir do essencial: quem é o usuário e qual
 * modelo usar. Monta o assistente (com operadores, base de
 * conhecimento, memória e quadro), as regras padrão e os armazenamentos.
 * Tudo o que o `DolfinhosModule` aceita pode ser passado por cima.
 */
export function defineDolfinhos<TCtx extends Ctx = Ctx>(options: DefineDolfinhosOptions<TCtx>): DolfinhosModuleOptions<TCtx> {
  const { model, appName, instructions, tools = [], delegation = 'auto', stores: given, adminRoles = ['ADMIN'], ...rest } = options;
  if (!given && !warned) {
    warned = true;
    console.warn(
      '[dolfinhos] Modo de teste: conversas, regras e auditoria ficam em memória e somem ao reiniciar. ' +
        'Para guardar, passe stores: postgresStores(pool) de dolfinhos.',
    );
  }
  const stores = given ?? inMemoryStores();
  const admins = new Set(adminRoles.map((r) => r.toUpperCase()));

  // Sobre quem a memória guarda preferências: a própria pessoa.
  const subjects: FactSubjects<TCtx> = ({ ctx }) => (ctx.userId != null ? { eu: { type: 'user', id: String(ctx.userId) } } : ({} as Record<string, never>));
  const scopes: MemoryScopes<TCtx> = ({ ctx }) => (ctx.userId != null ? { voce: { type: 'user', id: String(ctx.userId) } } : ({} as Record<string, never>));
  const about = appName ? `o ${appName}` : 'a aplicação';

  return {
    canManage: (ctx) => ((ctx.actor as { roles?: unknown } | undefined)?.roles as string[] | undefined ?? []).some((r) => typeof r === 'string' && admins.has(r.toUpperCase())),
    pod: ({ capabilities }) =>
      createOrchestrator<TCtx>({
        name: 'Assistente',
        capabilities: [
          ...capabilities,
          ...tools,
          knowledgeTool({ store: stores.knowledge, audience: 'internal' }),
          rememberTool({ store: stores.facts, subjects }),
          ...processMemoryTools({ store: stores.memoryItems, scopes }),
          ...boardTools({ store: stores.board }),
        ],
        delegation,
        orchestratorCapabilities: [{ kinds: ['read'] }, { names: ['lembrar'] }],
        model,
        operators: { store: stores.operators, memory: stores.memoryItems, usage: stores.usage },
        instructions: async ({ ctx, screen }) =>
          `Você ajuda o usuário a usar ${about}. Use as ferramentas para consultar e agir; não invente dados.` +
          (instructions ? `\n${instructions}` : '') +
          (await processMemoryPrompt({ store: stores.memoryItems, ctx, screen, scopes })),
        systemPrompt: ({ ctx, screen }) => memoryPrompt({ store: stores.facts, ctx, screen, subjects }),
      }),
    policies: [{ match: { capability: 'lembrar' }, mode: 'auto', description: 'Guardar uma preferência não precisa de aprovação.' }],
    ...stores,
    episodes: true,
    ...(appName ? { studio: { appName } } : {}),
    ...rest,
  } as DolfinhosModuleOptions<TCtx>;
}
