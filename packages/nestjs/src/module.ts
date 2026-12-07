import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { ModelConfigError, OperatorConflictError, TaskConflictError, type TaskStore, type EventBus, type TelemetryTracer, type ReportStore, type CatalogDiff, type CatalogStore, type ScheduledReport, type OperatorStore, type Actor, type DolfinhosTool, type FactStore, type FactSubject, type MemoryItemStore, type JobQueue, type Job, type KnowledgeStore, type MemoryAdapter, type ModelRouter, type Pod, type PolicyRule, type Pricing, type SettingsStore, type AuditStore, type UsageStore } from '@dolfinhos/core';
import {
  createDolfinhos,
  ConnectorValidationError,
  CredentialValidationError,
  sendNodeMcpResponse,
  sendNodeResponse,
  SettingsValidationError,
  EvalInputError,
  type Dolfinhos,
  type DolfinhosMcpOptions,
  type McpServer,
  type RunFinishedInfo,
  type TriggerDefinition,
} from '@dolfinhos/server';
import {
  All,
  Body,
  type CanActivate,
  Controller,
  Delete,
  Get,
  Inject,
  Injectable,
  type MiddlewareConsumer,
  Module,
  type NestModule,
  Param,
  type DynamicModule,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  Post,
  Put,
  Query,
  Req,
  RequestMethod,
  Res,
  UseGuards,
} from '@nestjs/common';
import { DiscoveryModule, DiscoveryService, MetadataScanner, ModuleRef } from '@nestjs/core';
import type { LanguageModel } from 'ai';
import { buildCapabilities, createApiCaller, type ApiCaller, type CapabilityOverride, type DiscoveredCapability, type NestDolfinhosContext } from './capabilities.js';
import { AiIgnore } from './decorators.js';
import { describeCapabilities } from './describe.js';
import { discoverRoutes, type RouteInfo } from './discovery.js';
import { studioMiddleware, studioRoutes, type StudioOptions } from './studio/serve.js';
import { z } from 'zod';

export const DOLFINHOS_OPTIONS = Symbol('DOLFINHOS_OPTIONS');

export interface NestMcpOptions<TCtx extends NestDolfinhosContext = NestDolfinhosContext>
  extends Omit<DolfinhosMcpOptions<TCtx>, 'tools'> {
  /**
   * Contexto específico para requisições do endpoint MCP (ex.: API key / Personal Access Token).
   * Sem ele, usa a mesma função `context` do `DolfinhosModule`.
   */
  context?: (request: any) => TCtx | null | Promise<TCtx | null>;
  /** Tools extras expostas no MCP além das rotas descobertas e das tools do `pod`. */
  tools?: DolfinhosTool<TCtx>[] | ((args: PodFactoryArgs<TCtx>) => DolfinhosTool<TCtx>[]);
}

export interface DolfinhosModuleOptions<TCtx extends NestDolfinhosContext = NestDolfinhosContext> {
  /**
   * Monta o contexto seguro a partir da requisição já autenticada pela
   * aplicação (`null` responde 401). Deve trazer `actor` e, se houver,
   * `tenantId`/`userId`.
   */
  context: (request: any) => TCtx | null | Promise<TCtx | null>;
  /**
   * Monta os agentes a partir das capacidades descobertas.
   * Opcional quando usado apenas como servidor MCP (`mcp`).
   */
  pod?: (args: PodFactoryArgs<TCtx>) => Pod<TCtx>;
  /** Outros pods (ex.: o bot de atendimento), por nome. */
  pods?: (args: PodFactoryArgs<TCtx>) => Record<string, Pod<TCtx>>;
  /**
   * Expõe as capacidades descobertas, preferências, regras, base de conhecimento
   * e auditoria como um servidor MCP em `POST /<path>/mcp` (Streamable HTTP).
   * Passe `true` ou opções (`readOnly`, `instructions`, `mode`, `prompts`…).
   */
  mcp?: boolean | NestMcpOptions<TCtx>;
  /**
   * Contexto de um ator de serviço (bot, automação), com as credenciais com
   * que ele chama a API. Necessário para a caixa de aprovações e os eventos.
   */
  serviceContext?: (args: {
    tenantId: string | null;
    actor: Actor;
    channel: string;
    meta?: Record<string, unknown> | null;
    moduleRef: ModuleRef;
  }) => TCtx | Promise<TCtx>;
  /** Chamado ao fim de toda execução (ex.: mandar ao cliente a resposta aprovada na caixa). */
  onRunFinished?: (info: RunFinishedInfo<TCtx> & { moduleRef: ModuleRef }) => void | Promise<void>;
  /** Eventos que a aplicação emite (`DolfinhosService.emit`). */
  events?: Record<string, { description: string }>;
  /** Gatilhos fixos da aplicação. */
  triggers?: TriggerDefinition[];
  /** Quem decide os pedidos da caixa de aprovações. Padrão: `canManage`. */
  canApprove?: (ctx: TCtx) => boolean;
  /** Armazenamento de sessões. Obrigatório quando `pod` é informado. */
  memory?: MemoryAdapter;
  settings?: SettingsStore;
  audit?: AuditStore;
  auditReads?: boolean;
  /** Uso de tokens e custos (rota `GET /dolfinhos/usage` e limite mensal por empresa). */
  usage?: UsageStore;
  pricing?: Pricing;
  /** Base de conhecimento (rotas `/dolfinhos/knowledge`). */
  knowledge?: KnowledgeStore;
  /** Memória de fatos (rotas `/dolfinhos/facts`). */
  facts?: FactStore;
  /**
   * Memória de processos (rotas `/dolfinhos/memory-items`): quem administra
   * revisa propostas, cria e apaga; cada pessoa vê e apaga as preferências dela.
   */
  memoryItems?: MemoryItemStore;
  /**
   * Fila durável (ex.: `createPostgresJobQueue`): bots, automações e agenda
   * rodam fora do pedido HTTP, com repetição. Necessária para a agenda.
   */
  queue?: JobQueue;
  /** Trabalhos próprios da aplicação na mesma fila, por tipo. */
  jobs?: Record<string, (job: Job) => Promise<void>>;
  /**
   * Quadro de tarefas e missões (rotas `/dolfinhos/board`). Tarefas de
   * operadores rodam no worker. Quem administra faz tudo; os outros criam
   * tarefas para pessoas e mexem nas que são deles.
   */
  board?: TaskStore;
  /**
   * Avisos para as telas abertas (rota `/dolfinhos/stream`). Padrão: só este
   * processo. Com várias instâncias, `createPostgresEventBus({ client: pool })`.
   */
  bus?: EventBus;
  /**
   * Foto das capacidades (`createPostgresCatalogStore`): ao subir, o que
   * entrou, saiu ou mudou de risco vai para o log e para a aba Operadores do
   * Studio (rota `GET /dolfinhos/capabilities/changes`).
   */
  catalog?: CatalogStore;
  /** Relatórios da agenda (rota `GET /dolfinhos/reports`). */
  reports?: ReportStore;
  /** Chamado a cada relatório guardado (ex.: pegar o serviço de e-mail com `moduleRef` e mandar). */
  onReport?: (report: ScheduledReport, args: { moduleRef: ModuleRef }) => void | Promise<void>;
  /** Tracer do OpenTelemetry (`trace.getTracer('dolfinhos')`): spans das execuções e das ferramentas. */
  tracer?: TelemetryTracer;
  /**
   * Roda a fila e o quadro neste processo. Padrão: sim, quando há `queue` ou `board`. Desligue nas
   * instâncias que só atendem HTTP se tiver um processo só para trabalhos.
   */
  worker?: boolean | { pollMs?: number; limit?: number };
  /** Grava episódios ao fim das execuções que alteraram algo (veja `createDolfinhos`). */
  episodes?: NonNullable<Parameters<typeof createDolfinhos>[0]['episodes']>;
  /**
   * Operadores (rotas `/dolfinhos/operators`): quem está no painel vê os
   * ativos; quem administra cria, edita, pausa e ativa. Passe o mesmo ao
   * `createOrchestrator({ operators: { store } })`.
   */
  operators?: OperatorStore;
  /** Provedores e modelos por empresa (`createModelRouter`): rotas `/dolfinhos/models`, só para quem administra. */
  models?: ModelRouter;
  /** Chaves de API por empresa (rotas `/dolfinhos/credentials`, só para quem administra). */
  credentials?: NonNullable<Parameters<typeof createDolfinhos>[0]['credentials']>;
  /**
   * Conectores que a empresa liga no Studio (rotas `/dolfinhos/connectors`, só
   * para quem administra). Precisa de `credentials`. Passe as ações ao pod com
   * `connectorTools(connectors, credentials.store)`.
   */
  connectors?: NonNullable<Parameters<typeof createDolfinhos>[0]['connectors']>;
  /** Pod que atende as mensagens que chegam pelos conectores. Padrão: o principal. */
  inboundPod?: string;
  /**
   * Como a memória chama a própria pessoa que está no painel, para ela ver e
   * apagar as preferências dela. Padrão: `{ type: 'user', id: actor.id }`.
   */
  selfSubject?: (ctx: TCtx) => Pick<FactSubject, 'type' | 'id'> | null;
  /** Regras de autonomia da aplicação (ficam abaixo das regras finais e acima dos padrões). */
  policies?: PolicyRule<TCtx>[];
  /** Quem pode ver e editar as configurações da empresa e a auditoria. Padrão: ninguém. */
  canManage?: (ctx: TCtx) => boolean;
  /** Cabeçalhos da requisição repassados nas chamadas à API como o usuário. Padrão: authorization e cookie. */
  forwardHeaders?: string[];
  /** Endereço da própria API para as chamadas internas. Padrão: `http://127.0.0.1:${PORT ?? 3000}`. */
  apiUrl?: string;
  /** Prefixo global da aplicação (`app.setGlobalPrefix`). */
  globalPrefix?: string;
  /** Rota do Dolfinhos. Padrão: `dolfinhos`. `false` não registra rotas (uso só pelo serviço). */
  path?: string | false;
  /**
   * Página do Studio (conversa de teste e administração) em `/<path>/studio`.
   * Padrão: ligada. Quem não administra só conversa; os dados passam pelo
   * `context` e pelas permissões de sempre.
   */
  studio?: boolean | StudioOptions;
  /** Guards extras para as rotas do Dolfinhos, se a aplicação não tiver guard global. */
  guards?: Array<CanActivate | Function>;
  /** Arquivo gerado por `dolfinhos generate`. Padrão: `dolfinhos.capabilities.json` no diretório atual. */
  capabilitiesFile?: string | false;
  /** Ajustes por capacidade, por cima do arquivo gerado. */
  overrides?: Record<string, CapabilityOverride>;
  /** Rotas públicas são ignoradas; troque a detecção se a aplicação marcar de outro jeito. */
  isPublic?: (metadataKeys: unknown[]) => boolean;
  /** Só expõe as rotas aceitas (modo lista permitida). Padrão: todas as autenticadas. */
  include?: (route: RouteInfo) => boolean;
  /** Versionamento por URI da aplicação. */
  uriVersioning?: { prefix?: string; defaultVersion?: string };
  /**
   * Quem pode pedir descrições ao modelo (`dolfinhos generate`), que custa
   * chamadas de IA. Padrão: quem passa no `canManage`, fora de produção.
   */
  canDescribe?: (ctx: TCtx) => boolean;
  /** Modelo usado pelo `dolfinhos generate` para escrever títulos e descrições. */
  describeModel?: LanguageModel;
  /** Uma frase sobre a aplicação, para o gerador escrever no vocabulário certo. */
  describeContext?: string;
  /** Roda o `migrate()` dos armazenamentos ao subir. Padrão: true. */
  migrate?: boolean;
  owner?: (ctx: TCtx) => { tenantId: string | null; userId: string | null };
  allowAnonymousSessions?: boolean;
  onError?: (error: unknown) => void;
}

export interface PodFactoryArgs<TCtx extends NestDolfinhosContext> {
  capabilities: DolfinhosTool<TCtx>[];
  call: ApiCaller;
  /** Para pegar serviços da aplicação (`moduleRef.get(Servico, { strict: false })`). */
  moduleRef: ModuleRef;
}

/**
 * A camada de IA da aplicação, injetável em qualquer lugar:
 * `constructor(private readonly ai: DolfinhosService) {}` e depois
 * `this.ai.client.task({ ctx, instruction })`.
 */
@Injectable()
export class DolfinhosService implements OnApplicationBootstrap, OnApplicationShutdown {
  private dolfinhos?: Dolfinhos<NestDolfinhosContext>;
  private worker?: { stop(): Promise<void> };
  /** Capacidades descobertas na inicialização. */
  capabilities: DiscoveredCapability[] = [];
  /** Chama a própria API como o ator do contexto (útil para montar contexto de tela, por exemplo). */
  readonly call: ApiCaller;

  constructor(
    @Inject(DOLFINHOS_OPTIONS) private readonly options: DolfinhosModuleOptions,
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService,
    @Inject(MetadataScanner) private readonly scanner: MetadataScanner,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
  ) {
    this.call = createApiCaller(() => options.apiUrl ?? `http://127.0.0.1:${process.env.PORT ?? 3000}`);
  }

  async onApplicationBootstrap() {
    const options = this.options;
    const warn = (message: string) => console.warn(`[dolfinhos] ${message}`);
    const fromFile = await loadCapabilitiesFile(options.capabilitiesFile, warn);
    const routes = discoverRoutes(this.discovery, this.scanner, {
      ...(options.globalPrefix ? { globalPrefix: options.globalPrefix } : {}),
      ...(options.isPublic ? { isPublic: options.isPublic } : {}),
      ...(options.include ? { include: options.include } : {}),
      ...(options.uriVersioning ? { uriVersioning: options.uriVersioning } : {}),
      warn,
    });
    this.capabilities = buildCapabilities(routes, { call: this.call, fileOverrides: fromFile, ...(options.overrides ? { overrides: options.overrides } : {}), warn });
    const discoveredTools = this.capabilities.map((c) => c.tool);
    const factoryArgs = { capabilities: discoveredTools, call: this.call, moduleRef: this.moduleRef };
    const pod = options.pod?.(factoryArgs);
    const pods = options.pods?.(factoryArgs);
    const mcpOption: boolean | DolfinhosMcpOptions<NestDolfinhosContext> | undefined =
      options.mcp === true
        ? true
        : options.mcp
          ? (() => {
              const { context: _ctx, tools, ...rest } = options.mcp;
              const resolvedTools = typeof tools === 'function' ? tools(factoryArgs) : tools;
              return { ...rest, ...(resolvedTools ? { tools: resolvedTools } : {}) };
            })()
          : undefined;
    // Nomes conhecidos: rotas descobertas, tools próprias dos agentes e tools extras do MCP.
    const known = new Set(this.capabilities.map((c) => c.name));
    for (const p of [...(pod ? [pod] : []), ...Object.values(pods ?? {})]) for (const agent of p.agents.values()) for (const t of agent.tools ?? []) known.add(t.name);
    if (typeof mcpOption === 'object' && mcpOption?.tools) for (const t of mcpOption.tools) known.add(t.name);
    warnUnknownCapabilities(options.policies ?? [], known);
    const moduleRef = this.moduleRef;
    const { serviceContext, onRunFinished } = options;
    this.dolfinhos = createDolfinhos({
      ...(pod ? { pod } : {}),
      ...(pods ? { pods } : {}),
      capabilities: discoveredTools,
      ...(mcpOption ? { mcp: mcpOption } : {}),
      ...(serviceContext
        ? {
            // Bots e automações chamam a API com as credenciais que a aplicação dá ao ator de serviço.
            serviceContext: async (args: { tenantId: string | null; actor: Actor; channel: string; meta?: Record<string, unknown> | null }) => ({
              channel: args.channel,
              ...(await serviceContext({ ...args, moduleRef })),
            }),
          }
        : {}),
      ...(onRunFinished ? { onRunFinished: (info: RunFinishedInfo<NestDolfinhosContext>) => onRunFinished({ ...info, moduleRef }) } : {}),
      ...(options.events ? { events: options.events } : {}),
      ...(options.triggers ? { triggers: options.triggers } : {}),
      ...(options.memory ? { memory: options.memory } : {}),
      ...(options.settings ? { settings: options.settings } : {}),
      ...(options.audit ? { audit: options.audit } : {}),
      ...(options.usage ? { usage: options.usage } : {}),
      ...(options.knowledge ? { knowledge: options.knowledge } : {}),
      ...(options.facts ? { facts: options.facts } : {}),
      ...(options.memoryItems ? { memoryItems: options.memoryItems } : {}),
      ...(options.queue ? { queue: options.queue } : {}),
      ...(options.jobs ? { jobs: options.jobs } : {}),
      ...(options.board ? { board: options.board } : {}),
      ...(options.bus ? { bus: options.bus } : {}),
      ...(options.tracer ? { tracer: options.tracer } : {}),
      ...(options.reports ? { reports: options.reports } : {}),
      ...(options.catalog ? { catalog: options.catalog } : {}),
      ...(options.onReport ? { onReport: (report: ScheduledReport) => options.onReport!(report, { moduleRef }) } : {}),
      ...(options.episodes ? { episodes: options.episodes } : {}),
      ...(options.operators ? { operators: options.operators } : {}),
      ...(options.credentials ? { credentials: options.credentials } : {}),
      ...(options.connectors ? { connectors: options.connectors } : {}),
      ...(options.inboundPod ? { inboundPod: options.inboundPod } : {}),
      ...(options.models ? { models: options.models } : {}),
      ...(options.pricing ? { pricing: options.pricing } : {}),
      ...(options.policies ? { policies: options.policies } : {}),
      ...(options.auditReads ? { auditReads: true } : {}),
      ...(options.owner ? { owner: options.owner } : {}),
      ...(options.allowAnonymousSessions ? { allowAnonymousSessions: true } : {}),
      ...(options.onError ? { onError: options.onError } : {}),
    });
    if (options.migrate !== false) {
      for (const store of [options.memory, options.settings, options.audit, options.usage, options.knowledge, options.facts, options.memoryItems, options.queue, options.board, options.reports, options.catalog, options.operators, options.credentials?.store]) {
        const migrate = (store as { migrate?: () => Promise<void> } | undefined)?.migrate;
        if (migrate) await migrate.call(store).catch((e: unknown) => options.onError?.(e));
      }
    }
    if (options.catalog) {
      try {
        const diff = await this.dolfinhos!.catalog.sync();
        if (diff) warn(catalogSummary(diff));
      } catch (error) {
        options.onError?.(error);
      }
    }
    if ((options.queue || options.board) && options.worker !== false) {
      const settings = typeof options.worker === 'object' ? options.worker : {};
      this.worker = this.dolfinhos!.startWorker({ ...(settings.pollMs ? { pollMs: settings.pollMs } : {}), ...(settings.limit ? { limit: settings.limit } : {}) });
    }
  }

  /** Espera a leva em andamento da fila terminar (use `app.enableShutdownHooks()`). */
  async onApplicationShutdown() {
    await this.worker?.stop();
  }

  /** O cliente do Dolfinhos (chat, approve, task, settings, audit, mcp...). */
  get client(): Dolfinhos<NestDolfinhosContext> {
    if (!this.dolfinhos) throw new Error('Dolfinhos ainda não iniciou: use depois do bootstrap da aplicação.');
    return this.dolfinhos;
  }

  /** Servidor MCP da aplicação, quando `mcp` está configurado. */
  get mcp(): McpServer<NestDolfinhosContext> | undefined {
    return this.client.mcp;
  }

  /** Indica se a aplicação configurou um `pod` de chat/agentes (falso no modo só-MCP). */
  get hasPod(): boolean {
    return Boolean(this.options.pod);
  }

  /** Contexto seguro de uma requisição HTTP autenticada, com as credenciais para agir como o usuário. */
  async contextFromRequest(request: { headers: Record<string, string | string[] | undefined> }): Promise<NestDolfinhosContext | null> {
    const ctx = await this.options.context(request);
    if (!ctx) return null;
    const credentials = this.forwardedCredentials(request);
    return { channel: 'app', ...ctx, credentials: { ...credentials, ...ctx.credentials } };
  }

  /** Contexto seguro de uma requisição MCP (sempre com `channel: 'mcp'`). */
  async mcpContextFromRequest(request: { headers: Record<string, string | string[] | undefined> }): Promise<NestDolfinhosContext | null> {
    const customContext = typeof this.options.mcp === 'object' ? this.options.mcp.context : undefined;
    const ctx = await (customContext ?? this.options.context)(request);
    if (!ctx) return null;
    const credentials = this.forwardedCredentials(request);
    return { ...ctx, channel: 'mcp', credentials: { ...credentials, ...ctx.credentials } };
  }

  private forwardedCredentials(request: { headers: Record<string, string | string[] | undefined> }) {
    const credentials: Record<string, string> = {};
    for (const rawName of this.options.forwardHeaders ?? ['authorization', 'cookie']) {
      const name = rawName.toLowerCase();
      const value = request.headers[name];
      if (typeof value === 'string') credentials[name] = value;
    }
    return credentials;
  }

  canManage(ctx: NestDolfinhosContext) {
    return this.options.canManage?.(ctx) ?? false;
  }

  /** A própria pessoa como assunto da memória (preferências dela). */
  selfSubject(ctx: NestDolfinhosContext) {
    if (this.options.selfSubject) return this.options.selfSubject(ctx);
    const actor = ctx.actor as Actor | undefined;
    return actor?.type === 'user' ? { type: 'user', id: actor.id } : null;
  }

  canApprove(ctx: NestDolfinhosContext) {
    return this.options.canApprove ? this.options.canApprove(ctx) : this.canManage(ctx);
  }

  /**
   * Avisa que um evento aconteceu e segue sem esperar: os gatilhos e as
   * automações rodam em segundo plano, e erros vão para `onError`.
   */
  emit(event: string, args: { tenantId: string | null; payload: Record<string, unknown> }) {
    void Promise.resolve()
      .then(() => this.client.emit(event, args))
      .catch((error: unknown) => {
        if (this.options.onError) this.options.onError(error);
        else console.error('[dolfinhos] evento', event, error);
      });
  }

  canDescribe(ctx: NestDolfinhosContext) {
    if (this.options.canDescribe) return this.options.canDescribe(ctx);
    return process.env.NODE_ENV !== 'production' && this.canManage(ctx);
  }

  /** Títulos e descrições propostos pelo modelo (usado pelo `dolfinhos generate`). */
  async describe(names?: string[]) {
    if (!this.options.describeModel) throw new Error('Configure `describeModel` no DolfinhosModule para gerar descrições.');
    const selected = names?.length ? this.capabilities.filter((c) => names.includes(c.name)) : this.capabilities;
    return describeCapabilities(selected, this.options.describeModel, {
      ...(this.options.describeContext ? { context: this.options.describeContext } : {}),
    });
  }
}

/** Nome de capacidade digitado errado numa política faria a regra nunca valer: avisa ao subir. */
function warnUnknownCapabilities(policies: PolicyRule<any>[], known: Set<string>) {
  const unknown = new Set<string>();
  for (const rule of policies) {
    const names = rule.match?.capability;
    for (const name of Array.isArray(names) ? names : names ? [names] : []) {
      if (!name.endsWith('*') && !known.has(name)) unknown.add(name);
    }
  }
  if (unknown.size) console.warn(`[dolfinhos] Políticas citam capacidades que não existem: ${[...unknown].join(', ')}`);
}

const overrideSchema = z
  .object({
    title: z.string().max(120).optional(),
    description: z.string().max(2000).optional(),
    kind: z.enum(['read', 'create', 'update', 'delete', 'action', 'send']).optional(),
    risk: z.enum(['low', 'medium', 'high']).optional(),
    tags: z.array(z.string().max(60)).max(20).optional(),
    entity: z.string().max(60).optional(),
    ignore: z.boolean().optional(),
  })
  .strict();
const fileSchema = z.record(z.string(), overrideSchema);

/**
 * Lê o arquivo gerado. Falha fechado: arquivo indicado que não existe, JSON
 * quebrado ou formato inválido impedem a subida, porque perder os `ignore`
 * exporia à IA ações que o time escondeu. Só a ausência do arquivo padrão
 * (antes do primeiro `generate`) é tolerada, com aviso.
 */
/** Uma linha para o log: o que entrou, saiu e mudou desde a última subida. */
export function catalogSummary(diff: CatalogDiff) {
  const parts = [
    diff.added.length ? `entraram ${diff.added.join(', ')}` : '',
    diff.removed.length ? `saíram ${diff.removed.join(', ')}` : '',
    diff.changed.length ? `mudaram ${diff.changed.map((c) => `${c.name} (${c.fields.map((f) => ({ kind: 'tipo', risk: 'risco', parameters: 'parâmetros' })[f]).join(', ')})`).join(', ')}` : '',
  ].filter(Boolean);
  return `Capacidades desde a última subida: ${parts.join('; ')}. Revise as regras e os operadores no Studio.`;
}

export async function loadCapabilitiesFile(file: string | false | undefined, warn: (m: string) => void): Promise<Record<string, CapabilityOverride>> {
  if (file === false) return {};
  const path = resolve(file ?? 'dolfinhos.capabilities.json');
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (file === undefined && (error as NodeJS.ErrnoException).code === 'ENOENT') {
      warn(`Sem ${path}: rode "dolfinhos generate" para títulos e descrições legíveis.`);
      return {};
    }
    throw new Error(`Dolfinhos: não consegui ler ${path}: ${(error as Error).message}`);
  }
  const parsed = fileSchema.safeParse(JSON.parse(text));
  if (!parsed.success) throw new Error(`Dolfinhos: ${path} inválido: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  return parsed.data as Record<string, CapabilityOverride>;
}

type NodeResponse = Parameters<typeof sendNodeResponse>[0];
const nodeResponse = (res: unknown) => ((res as { raw?: NodeResponse }).raw ?? res) as NodeResponse;

function json(res: unknown, status: number, body: unknown) {
  const out = nodeResponse(res);
  out.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  out.end(JSON.stringify(body));
}

const UNAUTHORIZED = { error: { code: 'unauthorized', message: 'Não autenticado.' } };
const FORBIDDEN = { error: { code: 'forbidden', message: 'Só quem administra a empresa pode fazer isso.' } };

/**
 * Webhooks dos conectores (WhatsApp…): sem login e sem os guards do módulo,
 * porque quem chama é o provedor. Quem confere a origem é o conector, com o
 * segredo da empresa (assinatura da Meta, token da Evolution). Com um guard
 * global na aplicação, libere `/<caminho>/inbound/*` nele.
 */
function createInboundController(path: string) {
  @AiIgnore()
  @Controller(`${path}/inbound`)
  class DolfinhosInboundController {
    constructor(@Inject(DolfinhosService) private readonly service: DolfinhosService) {}

    @All(':connector/:tenant')
    async receive(@Req() req: any, @Res() res: unknown, @Param('connector') connector: string, @Param('tenant') tenant: string) {
      const out = await this.service.client.connectors.receive({
        connector,
        tenant,
        // O corpo cru vem do `rawBody: true` do NestFactory (a Meta assina os bytes exatos).
        request: { method: req.method, query: req.query ?? {}, headers: req.headers ?? {}, ...(req.rawBody !== undefined ? { rawBody: req.rawBody } : {}), body: req.body },
      });
      const r = nodeResponse(res);
      r.writeHead(out.status, { 'content-type': 'text/plain; charset=utf-8' });
      r.end(out.body ?? '');
    }
  }
  return DolfinhosInboundController;
}

function createController(path: string, guards: Array<CanActivate | Function>) {
  @AiIgnore()
  @Controller(path)
  @UseGuards(...guards)
  class DolfinhosController {
    constructor(@Inject(DolfinhosService) private readonly service: DolfinhosService) {}

    /** Painel: nova mensagem ou decisão de aprovação, respondida em SSE. */
    @Post()
    async chat(@Req() req: any, @Res() res: unknown, @Body() body: unknown) {
      if (!this.service.hasPod) return json(res, 404, { error: { code: 'not_found', message: 'Chat não habilitado nesta aplicação.' } });
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      await sendNodeResponse(nodeResponse(res), await this.service.client.handle({ body, ctx }));
    }

    /** Avisos da empresa em SSE ("aprovações mudaram", "quadro mudou"), de qualquer instância. */
    @Get('stream')
    async stream(@Req() req: any, @Res() res: unknown) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      await sendNodeResponse(nodeResponse(res), this.service.client.watch(this.service.client.tenantOf(ctx)));
    }

    /** Histórico de uma sessão, para restaurar o painel. */
    @Get()
    async history(@Req() req: any, @Res() res: unknown, @Query('sessionId') sessionId: string) {
      if (!this.service.hasPod) return json(res, 404, { error: { code: 'not_found', message: 'Chat não habilitado nesta aplicação.' } });
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!sessionId) return json(res, 400, { error: { code: 'bad_request', message: 'Informe sessionId.' } });
      await sendNodeResponse(nodeResponse(res), await this.service.client.history({ sessionId, ctx }));
    }

    /** Catálogo descoberto + tools customizadas, com tipo e risco. */
    /** O que mudou nas capacidades entre as subidas e os operadores da empresa que perderam ações. */
    @Get('capabilities/changes')
    async capabilityChanges(@Req() req: any, @Res() res: unknown) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      json(res, 200, await this.service.client.catalog.changes(this.service.client.tenantOf(ctx)));
    }

    @Get('capabilities')
    async capabilities(@Req() req: any, @Res() res: unknown) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      const discovered = new Map(this.service.capabilities.map((c) => [c.name, c]));
      json(
        res,
        200,
        this.service.client.capabilities().map((cap) => {
          const match = discovered.get(cap.name);
          return match
            ? { ...cap, http: `${match.route.method} ${match.route.path}`, handler: `${match.route.controller}.${match.route.handler}` }
            : cap;
        }),
      );
    }

    /** Endpoint MCP (Streamable HTTP stateless) para Claude, Gemini, Cursor e outros clientes. */
    @Post('mcp')
    async mcpPost(@Req() req: any, @Res() res: unknown, @Body() body: unknown) {
      const mcp = this.service.mcp;
      if (!mcp) return json(res, 404, { error: { code: 'not_found', message: 'MCP não habilitado nesta aplicação.' } });
      const ctx = await this.service.mcpContextFromRequest(req);
      if (!ctx) {
        const out = nodeResponse(res);
        const wwwAuth = mcp.oauth
          ? { 'www-authenticate': `Bearer resource_metadata="${mcp.oauth.resourceMetadataUrl ?? `${mcp.oauth.resource.replace(/\/$/, '')}/.well-known/oauth-protected-resource`}"` }
          : {};
        out.writeHead(401, { 'content-type': 'application/json; charset=utf-8', ...wwwAuth });
        out.end(JSON.stringify(UNAUTHORIZED));
        return;
      }
      const out = nodeResponse(res);
      const abort = new AbortController();
      const onClose = () => {
        if (!out.writableFinished) abort.abort();
      };
      out.on('close', onClose);
      try {
        const protocolHeader = req.headers?.['mcp-protocol-version'];
        const originHeader = req.headers?.origin;
        const result = await mcp.handle({
          body,
          ctx,
          protocolVersion: typeof protocolHeader === 'string' ? protocolHeader : null,
          origin: typeof originHeader === 'string' ? originHeader : null,
          signal: abort.signal,
        });
        sendNodeMcpResponse(out, result);
      } finally {
        out.off('close', onClose);
      }
    }

    @Get('mcp')
    mcpGet(@Res() res: unknown) {
      if (!this.service.mcp) return json(res, 404, { error: { code: 'not_found', message: 'MCP não habilitado nesta aplicação.' } });
      const out = nodeResponse(res);
      out.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: 'POST' });
      out.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Use POST para requisições MCP.' } }));
    }

    @Delete('mcp')
    mcpDelete(@Res() res: unknown) {
      if (!this.service.mcp) return json(res, 404, { error: { code: 'not_found', message: 'MCP não habilitado nesta aplicação.' } });
      const out = nodeResponse(res);
      out.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: 'POST' });
      out.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Servidor MCP stateless: sessões não são mantidas.' } }));
    }

    /** Títulos e descrições propostos pelo modelo, para o `dolfinhos generate` gravar. */
    @Post('capabilities/describe')
    async describe(@Req() req: any, @Res() res: unknown, @Body() body: { names?: string[] } | undefined) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canDescribe(ctx)) return json(res, 403, FORBIDDEN);
      try {
        json(res, 200, await this.service.describe(Array.isArray(body?.names) ? body.names : undefined));
      } catch (error) {
        json(res, 400, { error: { code: 'bad_request', message: error instanceof Error ? error.message : String(error) } });
      }
    }

    /** Regras e preferências da empresa de quem pergunta. */
    @Get('settings')
    async getSettings(@Req() req: any, @Res() res: unknown) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      json(res, 200, await this.service.client.settings.get(this.service.client.tenantOf(ctx)));
    }

    @Put('settings')
    async putSettings(@Req() req: any, @Res() res: unknown, @Body() body: unknown) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      try {
        json(res, 200, await this.service.client.settings.set(this.service.client.tenantOf(ctx), body, actorId(ctx)));
      } catch (error) {
        if (error instanceof SettingsValidationError) return json(res, 400, { error: { code: 'bad_request', message: error.message } });
        throw error;
      }
    }

    /** Pedidos de bots e automações esperando alguém da equipe. */
    @Get('approvals')
    async approvals(@Req() req: any, @Res() res: unknown) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canApprove(ctx)) return json(res, 403, FORBIDDEN);
      json(res, 200, await this.service.client.approvals.list({ tenantId: this.service.client.tenantOf(ctx) }));
    }

    @Post('approvals/:sessionId')
    async decide(@Req() req: any, @Res() res: unknown, @Param('sessionId') sessionId: string, @Body() body: unknown) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canApprove(ctx) || !ctx.actor) return json(res, 403, FORBIDDEN);
      const parsed = decisionSchema.safeParse(body);
      if (!parsed.success || !sessionId || sessionId.length > 200) {
        return json(res, 400, { error: { code: 'bad_request', message: 'Envie executionId e approved.' } });
      }
      const result = await this.service.client.approvals.decide({
        tenantId: this.service.client.tenantOf(ctx),
        sessionId,
        executionId: parsed.data.executionId,
        approved: parsed.data.approved,
        ...(parsed.data.reason ? { reason: parsed.data.reason } : {}),
        decidedBy: ctx.actor as Actor,
      });
      const { events: _events, ...summary } = result;
      if (result.error?.code === 'approval_not_found') return json(res, 404, { error: result.error });
      if (result.error?.code === 'conflict') return json(res, 409, { error: result.error });
      if (result.error?.code === 'session_not_found') return json(res, 410, { error: result.error });
      json(res, 200, summary);
    }

    /** Eventos que a aplicação emite, para a tela de automações. */
    @Get('events')
    async events(@Req() req: any, @Res() res: unknown) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      json(res, 200, this.service.client.events());
    }

    /** Próximo horário de cada agenda da empresa. */
    @Get('schedules')
    async schedules(@Req() req: any, @Res() res: unknown) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      json(res, 200, await this.service.client.schedules.upcoming(this.service.client.tenantOf(ctx)));
    }

    /** Quadro de tarefas: em aberto (padrão), `status=all`, ou só as minhas com `mine=1`. */
    @Get('board')
    async board(@Req() req: any, @Res() res: unknown, @Query('status') status?: string, @Query('mine') mine?: string, @Query('parent') parent?: string) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      const self = this.service.selfSubject(ctx);
      if (mine && !self) return json(res, 200, []);
      json(
        res,
        200,
        await this.service.client.board.list(this.service.client.tenantOf(ctx), {
          ...(status === 'all' ? {} : { status: ['open', 'doing', 'waiting'] }),
          ...(mine && self ? { assignee: self } : {}),
          ...(parent ? { parentId: parent } : {}),
        }),
      );
    }

    /** Cria (sem `id`) ou muda (com `id` e `version`) uma tarefa. Passar para operador é só para quem administra. */
    @Post('board')
    async boardSave(@Req() req: any, @Res() res: unknown, @Body() body: unknown) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      const tenantId = this.service.client.tenantOf(ctx);
      const input = (body ?? {}) as { id?: unknown; assignee?: { type?: unknown } | null };
      if (!this.service.canManage(ctx)) {
        if (input.assignee?.type === 'operator') return json(res, 403, FORBIDDEN);
        if (typeof input.id === 'string') {
          const task = await this.service.client.board.get(tenantId, input.id);
          const self = this.service.selfSubject(ctx);
          const own = !!task && !!self && ((task.assignee?.type === self.type && task.assignee.id === self.id) || (task.createdBy?.type === self.type && task.createdBy.id === self.id));
          if (task && (!own || task.assignee?.type === 'operator')) return json(res, 403, FORBIDDEN);
        }
      }
      try {
        json(res, 200, await this.service.client.board.save(tenantId, body, ctx.actor as Actor | undefined));
      } catch (error) {
        if (error instanceof SettingsValidationError) return json(res, 400, { error: { code: 'bad_request', message: error.message } });
        if (error instanceof TaskConflictError) return json(res, 409, { error: { code: 'conflict', message: error.message } });
        throw error;
      }
    }

    /** Operadores da empresa: quem administra vê todos; os outros, só os ativos (para mostrar nome e rosto). */
    @Get('operators')
    async operatorsList(@Req() req: any, @Res() res: unknown) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      const all = await this.service.client.operators.list(this.service.client.tenantOf(ctx));
      json(res, 200, this.service.canManage(ctx) ? all : all.filter((o) => o.status === 'active'));
    }

    /** Relatórios da agenda, mais recentes primeiro (`schedule` filtra por tarefa). */
    @Get('reports')
    async reportsList(@Req() req: any, @Res() res: unknown, @Query('schedule') schedule?: string, @Query('limit') limit?: string) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      json(
        res,
        200,
        await this.service.client.reports.list({
          tenantId: this.service.client.tenantOf(ctx),
          ...(schedule ? { scheduleId: schedule.slice(0, 60) } : {}),
          ...(limit ? { limit: Number(limit) } : {}),
        }),
      );
    }

    /** Painel dos operadores no período. Padrão: os últimos 30 dias. */
    @Get('operators/stats')
    async operatorsStats(@Req() req: any, @Res() res: unknown, @Query('from') from?: string, @Query('to') to?: string) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      const query = usageQuerySchema.safeParse({ from, to });
      if (!query.success) return json(res, 400, { error: { code: 'bad_request', message: 'Use from e to como datas ISO.' } });
      const now = Date.now();
      json(
        res,
        200,
        await this.service.client.operators.stats({
          tenantId: this.service.client.tenantOf(ctx),
          from: query.data.from ?? new Date(now - 30 * 86_400_000).toISOString(),
          to: query.data.to ?? new Date(now + 60_000).toISOString(),
        }),
      );
    }

    /**
     * Grava uma conversa da empresa como caso de avaliação (`dolfinhos eval record`).
     * As saídas das ferramentas vão no caso: revise antes de versionar.
     */
    @Post('evals/record')
    async evalsRecord(@Req() req: any, @Res() res: unknown, @Body() body: { sessionId?: unknown; name?: unknown } | undefined) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.slice(0, 128) : '';
      if (!sessionId) return json(res, 400, { error: { code: 'bad_request', message: 'Informe `sessionId`.' } });
      const name = typeof body?.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 200) : sessionId;
      const evalCase = await this.service.client.evals.record({ sessionId, name, ctx });
      if (!evalCase) return json(res, 404, { error: { code: 'session_not_found', message: 'Sessão não encontrada.' } });
      json(res, 200, evalCase);
    }

    /** Repete um caso com as regras e ferramentas de agora, sem chamar a IA nem rodar nada da aplicação. */
    @Post('evals/run')
    async evalsRun(@Req() req: any, @Res() res: unknown, @Body() body: unknown) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      try {
        json(res, 200, await this.service.client.evals.run({ evalCase: body, ctx }));
      } catch (error) {
        if (error instanceof EvalInputError) return json(res, 400, { error: { code: 'bad_request', message: error.message } });
        throw error;
      }
    }

    /** Cria (sem `version`) ou edita (com a `version` lida). Ativar uma proposta é editar o `status`. */
    @Post('operators')
    async operatorsSave(@Req() req: any, @Res() res: unknown, @Body() body: unknown) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      try {
        json(res, 200, await this.service.client.operators.save(this.service.client.tenantOf(ctx), body, actorId(ctx)));
      } catch (error) {
        if (error instanceof SettingsValidationError) return json(res, 400, { error: { code: 'bad_request', message: error.message } });
        if (error instanceof OperatorConflictError) return json(res, 409, { error: { code: 'conflict', message: error.message } });
        throw error;
      }
    }

    /** Documentos da base de conhecimento. */
    @Get('knowledge')
    async knowledgeList(@Req() req: any, @Res() res: unknown) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      json(res, 200, await this.service.client.knowledge.list(this.service.client.tenantOf(ctx)));
    }

    /** Testa a busca como o assistente (`audience=internal`) ou o bot de cliente (`all`) a veriam. */
    @Get('knowledge/search')
    async knowledgeSearch(@Req() req: any, @Res() res: unknown, @Query('q') q?: string, @Query('audience') audience?: string) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      if (!q?.trim()) return json(res, 400, { error: { code: 'bad_request', message: 'Informe q.' } });
      json(res, 200, await this.service.client.knowledge.search(this.service.client.tenantOf(ctx), q, audience === 'all' ? 'all' : 'internal'));
    }

    @Post('knowledge')
    async knowledgeSave(@Req() req: any, @Res() res: unknown, @Body() body: unknown) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      try {
        json(res, 200, await this.service.client.knowledge.save(this.service.client.tenantOf(ctx), body, actorId(ctx)));
      } catch (error) {
        if (error instanceof SettingsValidationError) return json(res, 400, { error: { code: 'bad_request', message: error.message } });
        throw error;
      }
    }

    @Delete('knowledge/:id')
    async knowledgeRemove(@Req() req: any, @Res() res: unknown, @Param('id') id: string) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      await this.service.client.knowledge.remove(this.service.client.tenantOf(ctx), id);
      json(res, 200, { ok: true });
    }

    /**
     * Memória. Sem `id`: de quem há fatos (só quem administra). Com `type` e
     * `id`: os fatos dessa pessoa; cada um vê os próprios (`type=user` e o seu id).
     */
    @Get('facts')
    async facts(@Req() req: any, @Res() res: unknown, @Query('type') type?: string, @Query('id') id?: string) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      const tenantId = this.service.client.tenantOf(ctx);
      const self = this.service.selfSubject(ctx);
      if (type && id) {
        const subject = { type: type.slice(0, 40), id: id.slice(0, 200) };
        const own = !!self && self.type === subject.type && self.id === subject.id;
        if (!own && !this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
        return json(res, 200, await this.service.client.facts.list({ tenantId, subject }));
      }
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      json(res, 200, await this.service.client.facts.subjects({ tenantId, ...(type ? { type: type.slice(0, 40) } : {}) }));
    }

    @Delete('facts/:id')
    async forget(@Req() req: any, @Res() res: unknown, @Param('id') id: string) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      const tenantId = this.service.client.tenantOf(ctx);
      const fact = await this.service.client.facts.get(tenantId, id);
      if (!fact) return json(res, 404, { error: { code: 'not_found', message: 'Este fato não existe mais.' } });
      const self = this.service.selfSubject(ctx);
      const own = !!self && fact.subject.type === self.type && fact.subject.id === self.id;
      if (!own && !this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      await this.service.client.facts.remove(tenantId, id);
      json(res, 200, { ok: true });
    }

    /**
     * Memória de processos. Quem administra vê tudo (filtros `kind` e `status`);
     * com `mine=1`, cada pessoa vê só o que vale para ela.
     */
    @Get('memory-items')
    async memoryItems(@Req() req: any, @Res() res: unknown, @Query('kind') kind?: string, @Query('status') status?: string, @Query('mine') mine?: string) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      const tenantId = this.service.client.tenantOf(ctx);
      if (mine) {
        const self = this.service.selfSubject(ctx);
        return json(res, 200, self ? await this.service.client.memoryItems.list(tenantId, { scope: self }) : []);
      }
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      const kinds = ['procedure', 'restriction', 'preference', 'episode'] as const;
      json(
        res,
        200,
        await this.service.client.memoryItems.list(tenantId, {
          ...(kinds.includes(kind as never) ? { kind: kind as (typeof kinds)[number] } : {}),
          ...(status === 'proposed' || status === 'active' ? { status } : {}),
        }),
      );
    }

    /** Cria, edita ou aprova (`status: 'active'`). Só quem administra. */
    @Post('memory-items')
    async memoryItemSave(@Req() req: any, @Res() res: unknown, @Body() body: unknown) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      try {
        json(res, 200, await this.service.client.memoryItems.save(this.service.client.tenantOf(ctx), body, ctx.actor as Actor | undefined));
      } catch (error) {
        if (error instanceof SettingsValidationError) return json(res, 400, { error: { code: 'bad_request', message: error.message } });
        throw error;
      }
    }

    /** Apaga (recusar uma proposta também é apagar). Cada pessoa apaga as próprias preferências. */
    @Delete('memory-items/:id')
    async memoryItemRemove(@Req() req: any, @Res() res: unknown, @Param('id') id: string) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      const tenantId = this.service.client.tenantOf(ctx);
      const item = await this.service.client.memoryItems.get(tenantId, id);
      if (!item) return json(res, 404, { error: { code: 'not_found', message: 'Esta memória não existe mais.' } });
      const self = this.service.selfSubject(ctx);
      const own = !!self && item.scope.type === self.type && item.scope.id === self.id;
      if (!own && !this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      await this.service.client.memoryItems.remove(tenantId, id);
      json(res, 200, { ok: true });
    }

    /** Provedor e modelos que a empresa usa, os papéis e os provedores disponíveis. */
    @Get('models')
    async models(@Req() req: any, @Res() res: unknown) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      json(res, 200, await this.service.client.models.describe(this.service.client.tenantOf(ctx)));
    }

    /** Modelos que a chave da empresa enxerga nesse provedor. */
    @Get('models/:provider/available')
    async availableModels(@Req() req: any, @Res() res: unknown, @Param('provider') provider: string) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      try {
        json(res, 200, await this.service.client.models.available(this.service.client.tenantOf(ctx), provider));
      } catch (error) {
        if (error instanceof ModelConfigError) return json(res, 400, { error: { code: 'bad_request', message: error.message } });
        throw error;
      }
    }

    @Put('models')
    async chooseModels(@Req() req: any, @Res() res: unknown, @Body() body: unknown) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      try {
        json(res, 200, await this.service.client.models.configure(this.service.client.tenantOf(ctx), body, ctx.actor as Actor | undefined));
      } catch (error) {
        if (error instanceof ModelConfigError) return json(res, 400, { error: { code: 'bad_request', message: error.message } });
        throw error;
      }
    }

    /** Volta ao automático (a chave cadastrada com os modelos sugeridos, ou a conta da plataforma). */
    @Delete('models')
    async resetModels(@Req() req: any, @Res() res: unknown) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      await this.service.client.models.reset(this.service.client.tenantOf(ctx), ctx.actor as Actor | undefined);
      json(res, 200, { ok: true });
    }

    /** Provedores de IA e se a empresa já cadastrou a chave (só o final dela). */
    @Get('credentials')
    async credentials(@Req() req: any, @Res() res: unknown) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      json(res, 200, await this.service.client.credentials.list(this.service.client.tenantOf(ctx)));
    }

    /** Testa a chave no provedor e grava criptografada. A resposta não traz a chave. */
    @Put('credentials/:name')
    async saveCredential(@Req() req: any, @Res() res: unknown, @Param('name') name: string, @Body() body: { value?: unknown } | undefined) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      try {
        json(res, 200, await this.service.client.credentials.set(this.service.client.tenantOf(ctx), name, body?.value, actorId(ctx), ctx.actor as Actor | undefined));
      } catch (error) {
        if (error instanceof CredentialValidationError) return json(res, 400, { error: { code: 'bad_request', message: error.message } });
        throw error;
      }
    }

    @Delete('credentials/:name')
    async removeCredential(@Req() req: any, @Res() res: unknown, @Param('name') name: string) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      await this.service.client.credentials.remove(this.service.client.tenantOf(ctx), name, ctx.actor as Actor | undefined);
      json(res, 200, { ok: true });
    }

    /** Conectores disponíveis e a situação de cada um na empresa (segredos só pelo final). */
    @Get('connectors')
    async connectors(@Req() req: any, @Res() res: unknown) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      json(res, 200, await this.service.client.connectors.list(this.service.client.tenantOf(ctx)));
    }

    /** Testa os dados no provedor sem gravar. */
    @Post('connectors/:id/test')
    async testConnector(@Req() req: any, @Res() res: unknown, @Param('id') id: string, @Body() body: { values?: unknown } | undefined) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      try {
        json(res, 200, await this.service.client.connectors.test(this.service.client.tenantOf(ctx), id, body?.values));
      } catch (error) {
        if (error instanceof ConnectorValidationError) return json(res, 400, { error: { code: 'bad_request', message: error.message } });
        throw error;
      }
    }

    /** Testa e grava ligado (criptografado). Segredo em branco mantém o salvo. */
    @Put('connectors/:id')
    async saveConnector(@Req() req: any, @Res() res: unknown, @Param('id') id: string, @Body() body: { values?: unknown } | undefined) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      try {
        json(res, 200, await this.service.client.connectors.save(this.service.client.tenantOf(ctx), id, body?.values, ctx.actor as Actor | undefined));
      } catch (error) {
        if (error instanceof ConnectorValidationError) return json(res, 400, { error: { code: 'bad_request', message: error.message } });
        throw error;
      }
    }

    /** Liga ou desliga sem apagar os dados. */
    @Post('connectors/:id/enabled')
    async enableConnector(@Req() req: any, @Res() res: unknown, @Param('id') id: string, @Body() body: { enabled?: unknown } | undefined) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      if (typeof body?.enabled !== 'boolean') return json(res, 400, { error: { code: 'bad_request', message: 'Envie enabled como true ou false.' } });
      try {
        json(res, 200, await this.service.client.connectors.setEnabled(this.service.client.tenantOf(ctx), id, body.enabled, ctx.actor as Actor | undefined));
      } catch (error) {
        if (error instanceof ConnectorValidationError) return json(res, 400, { error: { code: 'bad_request', message: error.message } });
        throw error;
      }
    }

    @Delete('connectors/:id')
    async removeConnector(@Req() req: any, @Res() res: unknown, @Param('id') id: string) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      try {
        await this.service.client.connectors.remove(this.service.client.tenantOf(ctx), id, ctx.actor as Actor | undefined);
      } catch (error) {
        if (error instanceof ConnectorValidationError) return json(res, 400, { error: { code: 'bad_request', message: error.message } });
        throw error;
      }
      json(res, 200, { ok: true });
    }

    /** Uso e custo de IA da empresa. Padrão: o mês atual. */
    @Get('usage')
    async usage(@Req() req: any, @Res() res: unknown, @Query('from') from?: string, @Query('to') to?: string) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      const query = usageQuerySchema.safeParse({ from, to });
      if (!query.success) return json(res, 400, { error: { code: 'bad_request', message: 'Use from e to como datas ISO.' } });
      const now = new Date();
      json(
        res,
        200,
        await this.service.client.usage.summary({
          tenantId: this.service.client.tenantOf(ctx),
          from: query.data.from ?? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString(),
          to: query.data.to ?? new Date(now.getTime() + 60_000).toISOString(),
        }),
      );
    }

    /** Registro de auditoria da empresa, mais recente primeiro. */
    @Get('audit')
    async audit(@Req() req: any, @Res() res: unknown, @Query('before') before?: string, @Query('limit') limit?: string, @Query('sessionId') sessionId?: string) {
      const ctx = await this.service.contextFromRequest(req);
      if (!ctx) return json(res, 401, UNAUTHORIZED);
      if (!this.service.canManage(ctx)) return json(res, 403, FORBIDDEN);
      const query = auditQuerySchema.safeParse({ before, limit, sessionId });
      if (!query.success) return json(res, 400, { error: { code: 'bad_request', message: 'Use limit entre 1 e 500 e before como data ISO.' } });
      json(
        res,
        200,
        await this.service.client.audit.list({
          tenantId: this.service.client.tenantOf(ctx),
          ...(query.data.before ? { before: query.data.before } : {}),
          ...(query.data.sessionId ? { sessionId: query.data.sessionId } : {}),
          ...(query.data.limit ? { limit: query.data.limit } : {}),
        }),
      );
    }
  }
  return DolfinhosController;
}

const usageQuerySchema = z.object({
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});
const decisionSchema = z.object({
  executionId: z.string().min(1).max(128),
  approved: z.boolean(),
  reason: z.string().max(500).optional(),
});
const auditQuerySchema = z.object({
  before: z.iso.datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  sessionId: z.string().max(128).optional(),
});
const actorId = (ctx: NestDolfinhosContext) => (ctx.actor as { id?: string } | undefined)?.id;

/** Nome da aplicação no package.json de onde ela roda, para o título do Studio. */
function packageName(): string | undefined {
  try {
    const name = (JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8')) as { name?: unknown }).name;
    return typeof name === 'string' && name ? name.replace(/^@[^/]+\//, '') : undefined;
  } catch {
    return undefined;
  }
}

@Module({})
export class DolfinhosModule implements NestModule {
  constructor(@Inject(DOLFINHOS_OPTIONS) private readonly options: DolfinhosModuleOptions) {}

  configure(consumer: MiddlewareConsumer) {
    const { path, studio } = this.options;
    if (path === false || studio === false) return;
    const own = typeof studio === 'object' ? studio : {};
    const modulePath = path ?? 'dolfinhos';
    const studioPath = own.path ?? `${modulePath}/studio`;
    consumer
      .apply(studioMiddleware({ modulePath, studioPath, appName: own.appName ?? packageName() ?? 'a aplicação', appUrl: own.appUrl }))
      .forRoutes(...studioRoutes(studioPath).map((p) => ({ path: p, method: RequestMethod.GET })));
  }

  /** Registra o Dolfinhos na aplicação: descobre as rotas e expõe o serviço e as rotas do painel. */
  static forRoot<TCtx extends NestDolfinhosContext>(options: DolfinhosModuleOptions<TCtx>): DynamicModule {
    return {
      module: DolfinhosModule,
      global: true,
      imports: [DiscoveryModule],
      providers: [{ provide: DOLFINHOS_OPTIONS, useValue: options }, DolfinhosService],
      exports: [DolfinhosService],
      controllers: options.path === false ? [] : [createController(options.path ?? 'dolfinhos', options.guards ?? []), createInboundController(options.path ?? 'dolfinhos')],
    };
  }
}
