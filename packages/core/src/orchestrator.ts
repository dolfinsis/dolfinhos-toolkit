import type { LanguageModel } from 'ai';
import { z } from 'zod';
import { createPod, selectCapabilities, type AgentConfig, type AgentModelSettings, type CapabilitySelector, type Pod, type PodConfig, type PromptArgs, type Resolvable } from './pod.js';
import { defineTool, type CapabilityKind, type DolfinhosTool, type RiskLevel, type ServerContext } from './tool.js';
import {
  avatarFromSeed,
  CHIEF_OPERATOR_ID,
  ensureChief,
  MAX_PROPOSED_OPERATORS,
  operatorIdFrom,
  operatorInstructions,
  OperatorConflictError,
  type Operator,
  type OperatorStore,
} from './operators.js';
import type { UsageStore } from './usage.js';
import type { KnowledgeAudience } from './knowledge.js';
import type { MemoryItemStore } from './memory-items.js';
import { processMemoryPrompt } from './memory-tools.js';

/**
 * Saída especial de uma tool do orquestrador: o `runPod` aplica o efeito
 * (criar agente, devolver ao orquestrador, guardar o plano) e mostra ao
 * modelo só o resultado legível.
 */
export const DIRECTIVE = '__dolfinhos_directive';

export type Directive =
  | { spawn: { name: string; objective: string; instructions?: string; capabilities: string[]; operatorId?: string; maxActions?: number } }
  | { complete: { summary: string; pending?: string } }
  | { plan: { summary?: string; steps: PlanStep[] } };

/** Agente criado em tempo de execução, guardado na sessão para sobreviver a pausas. */
export interface DynamicAgentSpec {
  id: string;
  name: string;
  objective: string;
  instructions?: string;
  capabilities: string[];
  /** Quem criou (recebe o resultado no `concluir_tarefa`). */
  parentId: string;
  /** Presente quando é um operador cadastrado (e não um especialista temporário). */
  operatorId?: string;
  /** Limite de ações do operador por execução. */
  maxActions?: number;
}

export interface PlanStep {
  description: string;
  capabilities: string[];
  /** Quantas vezes as ações deste passo podem rodar. */
  times: number;
}

/** Plano aprovado: libera ações listadas, no número de vezes listado, até o fim do pedido. */
export interface ApprovedPlan {
  id: string;
  summary?: string;
  steps: PlanStep[];
  /** Usos restantes por capacidade. */
  remaining: Record<string, number>;
  /** Tipos de ação que o plano cobre; os outros continuam pedindo aprovação uma a uma. */
  covers: CapabilityKind[];
}

/** Uma capacidade como o orquestrador enxerga no catálogo. */
export interface CatalogEntry {
  name: string;
  title?: string;
  description: string;
  kind: CapabilityKind;
  risk: RiskLevel;
  tags: string[];
  entity?: string;
}

export interface OrchestrationConfig {
  workerModel: Resolvable<LanguageModel, any>;
  workerSettings?: AgentModelSettings;
  /** Tipos que um plano aprovado libera. Padrão: create, update e action (exclusão e envio seguem uma a uma). */
  planCovers: CapabilityKind[];
  /** O plano também libera ações de risco alto. Padrão: não. */
  planCoversHighRisk?: boolean;
  /** Máximo de especialistas criados por pedido. Padrão: 5. */
  maxWorkers: number;
  /** Tool que o especialista usa para devolver o resultado. */
  completeTool: DolfinhosTool<any>;
  /** Instruções extras para todo especialista criado. */
  workerInstructions?: string;
}

// --- busca ---------------------------------------------------------------------

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

/** Raiz simples: primeiras 4 letras, para "funil/funis", "fase/fases", "negocio/negocios", "criar/criacao". */
const stems = (text: string) =>
  new Set(
    normalize(text)
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3)
      .map((w) => w.slice(0, 4)),
  );

/** Busca por palavras no título, nome, etiquetas e descrição. Sem dependência nem chamada de IA. */
export function searchCatalog(catalog: CatalogEntry[], query: string, limit = 8): CatalogEntry[] {
  const terms = [...stems(query)];
  if (terms.length === 0) return catalog.slice(0, limit);
  const scored = catalog.map((entry) => {
    const fields: Array<[Set<string>, number]> = [
      [stems(entry.title ?? ''), 3],
      [stems(entry.name.replace(/_/g, ' ')), 2],
      [stems([...entry.tags, entry.entity ?? ''].join(' ')), 2],
      [stems(entry.description), 1],
    ];
    let score = 0;
    for (const term of terms) {
      for (const [set, weight] of fields) if (set.has(term)) score += weight;
    }
    return { entry, score };
  });
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.entry);
}

// --- tools do orquestrador ------------------------------------------------------

const directive = (value: Directive) => ({ [DIRECTIVE]: value });

export function isDirective(output: unknown): output is Record<typeof DIRECTIVE, Directive> {
  return Boolean(output && typeof output === 'object' && DIRECTIVE in output);
}

function orchestratorTools(names: Set<string>, titles: Map<string, string>) {
  const known = (list: string[]) => list.filter((n) => !names.has(n));

  const search = defineTool({
    name: 'buscar_capacidades',
    internal: true,
    title: 'Buscar ações',
    kind: 'read',
    description:
      'Procura, entre todas as ações da aplicação, as que servem para um pedido. Use antes de delegar ou propor um plano, com palavras do pedido ("criar funil", "mover negócio").',
    parameters: z.object({ consulta: z.string().trim().min(2).max(200), limite: z.number().int().min(1).max(20).optional() }),
    execute: async ({ consulta, limite }, _ctx, meta) => {
      const found = searchCatalog((await meta.catalog?.()) ?? [], consulta, limite ?? 8);
      return found.length
        ? found.map(({ name, title, description, kind, risk }) => ({ name, title, description, kind, risk }))
        : { encontrado: false, dica: 'Nenhuma ação com essas palavras. Tente sinônimos ou palavras mais gerais.' };
    },
  });

  const delegate = defineTool({
    name: 'delegar_tarefa',
    internal: true,
    title: 'Criar especialista',
    kind: 'read', // só organiza o trabalho; as ações do especialista passam pela política uma a uma
    description:
      'Cria um agente especialista para executar uma tarefa com as ações indicadas (nomes vindos de buscar_capacidades). Ele assume a conversa, faz o trabalho e devolve um resumo.',
    parameters: z.object({
      objetivo: z.string().trim().min(5).max(500).describe('O que o especialista deve fazer, com os dados que você já tem (IDs, nomes, valores).'),
      capacidades: z.array(z.string()).min(1).max(15).describe('Nomes das ações que ele pode usar.'),
      instrucoes: z.string().max(2000).optional(),
      nome: z.string().trim().max(60).optional().describe('Nome curto do especialista, ex.: "Especialista em funil".'),
    }),
    execute: async ({ objetivo, capacidades, instrucoes, nome }, _ctx, meta) => {
      const available = new Set(((await meta.catalog?.()) ?? []).map((c) => c.name));
      const unknown = capacidades.filter((c) => !available.has(c));
      if (unknown.length) throw new Error(`Ações inexistentes ou não permitidas aqui: ${unknown.join(', ')}. Use buscar_capacidades.`);
      return directive({
        spawn: {
          name: nome || 'Especialista',
          objective: objetivo,
          ...(instrucoes ? { instructions: instrucoes } : {}),
          capabilities: [...new Set(capacidades)],
        },
      });
    },
  });

  const stepSchema = z.object({
    descricao: z.string().trim().min(3).max(300),
    capacidades: z.array(z.string()).min(1).max(10),
    vezes: z.number().int().min(1).max(20).optional().describe('Quantas vezes essas ações rodam neste passo (ex.: 3 fases = 3).'),
  });
  const plan = defineTool({
    name: 'propor_plano',
    internal: true,
    title: 'Plano',
    kind: 'action',
    risk: 'low',
    requiresApproval: true,
    description:
      'Mostra ao usuário o plano de um pedido com duas ou mais alterações, para ele aprovar tudo de uma vez. Depois de aprovado, delegue a execução.',
    parameters: z
      .object({ resumo: z.string().max(300).optional(), passos: z.array(stepSchema).min(1).max(15) })
      .superRefine((value, ctx) => {
        const bad = known(value.passos.flatMap((p) => p.capacidades));
        if (bad.length) ctx.addIssue({ code: 'custom', message: `Ações inexistentes: ${[...new Set(bad)].join(', ')}. Use buscar_capacidades.` });
      }),
    approvalSummary: ({ resumo, passos }) =>
      [
        resumo ?? `Plano em ${passos.length} ${passos.length === 1 ? 'passo' : 'passos'}:`,
        ...passos.map((p, i) => {
          const actions = p.capacidades.map((c) => titles.get(c) ?? c).join(', ');
          const times = p.vezes ?? 1;
          return `${i + 1}. ${p.descricao} (${actions}${times > 1 ? `, até ${times}x${p.capacidades.length > 1 ? ' cada' : ''}` : ''})`;
        }),
        'O plano libera essas ações em qualquer registro, até o número de vezes indicado.',
      ].join('\n'),
    execute: ({ resumo, passos }) =>
      directive({
        plan: {
          ...(resumo ? { summary: resumo } : {}),
          steps: passos.map((p) => ({ description: p.descricao, capabilities: p.capacidades, times: p.vezes ?? 1 })),
        },
      }),
  });

  const complete = defineTool({
    name: 'concluir_tarefa',
    internal: true,
    title: 'Concluir tarefa',
    kind: 'read',
    description: 'Devolve a conversa ao orquestrador com o resumo do que você fez. Chame quando terminar ou se não conseguir continuar.',
    parameters: z.object({
      resumo: z.string().trim().min(3).max(2000),
      pendente: z.string().max(1000).optional().describe('O que ficou por fazer ou precisa do usuário.'),
    }),
    execute: ({ resumo, pendente }) => directive({ complete: { summary: resumo, ...(pendente ? { pending: pendente } : {}) } }),
  });

  return { search, delegate, plan, complete };
}

// --- operadores ------------------------------------------------------------------

export interface OrchestratorOperators<TCtx extends object> {
  store: OperatorStore;
  /** Empresa do contexto. Padrão: `ctx.tenantId ?? ctx.actor.tenantId`, como as sessões. */
  tenantOf?: (ctx: TCtx) => string | null;
  /**
   * Memória de processos: as restrições, preferências e procedimentos de cada
   * operador entram nas instruções dele quando é acionado (os da empresa toda
   * vão nas instruções comuns, com `processMemoryPrompt`).
   */
  memory?: MemoryItemStore;
  /** Quem vê a memória dos operadores. Padrão: `internal`. */
  memoryAudience?: KnowledgeAudience | ((ctx: TCtx) => KnowledgeAudience);
  /** Uso de modelos (o mesmo do servidor), para os limites de chamadas por minuto e custo diário de cada operador. */
  usage?: UsageStore;
}

/**
 * Confere os limites de chamadas por minuto e de custo em 24 h antes de
 * acionar o operador. O uso entra no registro ao fim de cada execução, então
 * execuções em andamento ainda não contam: é um freio, não um teto exato.
 */
async function limitReached<TCtx extends object>(config: OrchestratorOperators<TCtx>, tenantId: string | null, op: Operator): Promise<string | null> {
  const { callsPerMinute, dailyCost } = op.limits ?? {};
  if (!config.usage || (!callsPerMinute && !dailyCost)) return null;
  const now = Date.now();
  const to = new Date(now + 60_000).toISOString();
  if (callsPerMinute) {
    const recent = await config.usage.summary({ tenantId, operatorId: op.id, from: new Date(now - 60_000).toISOString(), to });
    if (recent.total.calls >= callsPerMinute) return `${op.name} atingiu o limite de ${callsPerMinute} chamadas por minuto. Tente de novo em instantes ou faça você mesmo.`;
  }
  if (dailyCost) {
    const query = { tenantId, operatorId: op.id, from: new Date(now - 86_400_000).toISOString(), to };
    const cost = config.usage.totalCost ? await config.usage.totalCost(query) : (await config.usage.summary(query)).total.cost;
    if (cost >= dailyCost) return `${op.name} atingiu o limite de custo das últimas 24 horas. Avise quem administra; não tente de novo hoje.`;
  }
  return null;
}

/** Memória que vale só para um operador. */
function operatorMemory<TCtx extends object>(config: OrchestratorOperators<TCtx>, ctx: TCtx, op: { id: string; name: string }) {
  if (!config.memory) return Promise.resolve('');
  return processMemoryPrompt({
    store: config.memory,
    ctx,
    scopes: () => ({ [op.name]: { type: 'operator', id: op.id, label: op.name } }),
    tenant: false,
    ...(config.memoryAudience ? { audience: config.memoryAudience } : {}),
    ...(config.tenantOf ? { tenantOf: config.tenantOf } : {}),
  });
}

/** Ações por operador acionado. Acima disso o modelo se perde entre ferramentas. */
const MAX_OPERATOR_ACTIONS = 40;

function defaultTenantOf(ctx: object): string | null {
  const c = ctx as ServerContext;
  const tenantId = c.tenantId ?? c.actor?.tenantId;
  return tenantId == null ? null : String(tenantId);
}

function operatorTools<TCtx extends object>(config: OrchestratorOperators<TCtx>) {
  const tenantOf = config.tenantOf ?? defaultTenantOf;

  const call = defineTool({
    name: 'acionar_operador',
    internal: true,
    title: 'Acionar operador',
    kind: 'read', // só organiza o trabalho; as ações do operador passam pela política uma a uma
    description:
      'Passa uma tarefa para um operador da equipe (ids na lista "Equipe"). Ele assume a conversa com as ações da função dele, faz o trabalho e devolve um resumo.',
    parameters: z.object({
      operador: z.string().trim().min(1).max(48).describe('Id do operador.'),
      objetivo: z.string().trim().min(5).max(500).describe('O que ele deve fazer, com os dados que você já tem (IDs, nomes, valores).'),
    }),
    execute: async ({ operador, objetivo }, ctx: TCtx, meta) => {
      const op = await config.store.get(tenantOf(ctx), operador);
      if (!op || op.id === CHIEF_OPERATOR_ID || op.status !== 'active') throw new Error(`Operador "${operador}" não existe ou não está ativo. Use um id da lista "Equipe".`);
      // Só o que a política deixa este contexto usar: o operador nunca ganha mais do que quem pediu.
      const allowed = selectCapabilities((await meta.catalog?.()) ?? [], op.capabilities).map((c) => c.name);
      if (!allowed.length) throw new Error(`${op.name} não tem ações permitidas para esta pessoa. Resolva você ou peça a quem administra para ajustar a função dele.`);
      const blocked = await limitReached(config, tenantOf(ctx), op);
      if (blocked) throw new Error(blocked);
      const instructions = [operatorInstructions(op), await operatorMemory(config, ctx, op)].filter(Boolean).join('\n');
      return directive({
        spawn: {
          name: op.name,
          objective: objetivo,
          capabilities: allowed.slice(0, MAX_OPERATOR_ACTIONS),
          operatorId: op.id,
          ...(op.limits?.actionsPerRun ? { maxActions: op.limits.actionsPerRun } : {}),
          ...(instructions ? { instructions } : {}),
        },
      });
    },
  });

  const propose = defineTool({
    name: 'propor_operador',
    internal: true,
    title: 'Propor operador',
    kind: 'read', // só cria uma proposta: nada roda até alguém que administra ativar no Studio
    description:
      'Propõe um novo operador para a equipe quando um tipo de trabalho se repete e nenhum operador cobre. Ele fica inativo até alguém que administra revisar e ativar.',
    parameters: z
      .object({
        nome: z.string().trim().min(2).max(40),
        funcao: z.string().trim().min(2).max(60).describe('Função curta, ex.: "Cobrança".'),
        descricao: z.string().trim().min(5).max(300).describe('Quando acionar este operador.'),
        persona: z.string().trim().max(1000).optional(),
        etiquetas: z.array(z.string().trim().min(1).max(80)).max(10).optional().describe('Etiquetas das ações da área (veja em buscar_capacidades).'),
        acoes: z.array(z.string().trim().min(1).max(80)).max(20).optional().describe('Nomes de ações específicas.'),
        restricoes: z.array(z.string().trim().min(3).max(300)).max(10).optional(),
        motivo: z.string().trim().min(5).max(500).describe('Por que a equipe precisa dele.'),
      })
      .refine((v) => v.etiquetas?.length || v.acoes?.length, 'Informe as etiquetas ou as ações da área do operador.'),
    execute: async (input, ctx: TCtx) => {
      const tenantId = tenantOf(ctx);
      const all = await config.store.list(tenantId);
      if (all.filter((o) => o.status === 'proposed').length >= MAX_PROPOSED_OPERATORS) {
        throw new Error('Já há propostas demais esperando revisão. Avise quem administra em vez de propor outra.');
      }
      const taken = new Set(all.map((o) => o.id));
      const base = operatorIdFrom(input.nome);
      let id = base;
      for (let n = 2; taken.has(id) || id === CHIEF_OPERATOR_ID; n++) id = `${base}-${n}`;
      try {
        await config.store.save({
          id,
          tenantId,
          name: input.nome,
          role: input.funcao,
          description: input.descricao,
          ...(input.persona ? { persona: input.persona } : {}),
          avatar: avatarFromSeed(id),
          capabilities: [
            ...(input.etiquetas?.length ? [{ tags: input.etiquetas }] : []),
            ...(input.acoes?.length ? [{ names: input.acoes }] : []),
          ],
          restrictions: input.restricoes ?? [],
          status: 'proposed',
          createdBy: { type: 'operator', id: CHIEF_OPERATOR_ID },
          reason: input.motivo,
        });
      } catch (error) {
        if (error instanceof OperatorConflictError) throw new Error('Outra proposta com esse nome acabou de ser criada. Tente outro nome.');
        throw error;
      }
      return { proposto: true, id, aviso: 'Fica inativo até alguém que administra revisar e ativar no Studio. Avise a pessoa.' };
    },
  });

  return { call, propose, tenantOf };
}

/** Identidade do chefe e lista da equipe, para o prompt do orquestrador. */
async function teamPrompt<TCtx extends object>(config: OrchestratorOperators<TCtx>, tenantId: string | null, ctx: TCtx) {
  const chief = await ensureChief(config.store, tenantId);
  const team = (await config.store.list(tenantId)).filter((o) => o.status === 'active' && o.id !== CHIEF_OPERATOR_ID);
  return [
    `Seu nome é ${chief.name} (${chief.role}).`,
    operatorInstructions(chief),
    await operatorMemory(config, ctx, chief),
    team.length
      ? 'Equipe (passe tarefas da área de cada um com acionar_operador; use delegar_tarefa só quando ninguém cobre):\n' +
        team.map((o) => `- ${o.id}: ${o.name}, ${o.role}${o.description ? `. ${o.description}` : ''}`).join('\n')
      : 'Ainda não há outros operadores. Se um tipo de trabalho se repetir, proponha um com propor_operador.',
  ]
    .filter(Boolean)
    .join('\n');
}

// --- criação ---------------------------------------------------------------------

export interface OrchestratorConfig<TCtx extends object = ServerContext> {
  name: string;
  /** Catálogo completo (ex.: descoberto da aplicação). */
  capabilities: DolfinhosTool<TCtx>[];
  /** Modelo do orquestrador (conversa, consultas, decisão de delegar). Pode depender do pedido (ex.: a chave da empresa). */
  model: Resolvable<LanguageModel, TCtx>;
  /** Modelo dos especialistas criados. Padrão: o mesmo do orquestrador. */
  workerModel?: Resolvable<LanguageModel, TCtx>;
  workerSettings?: AgentModelSettings;
  settings?: AgentModelSettings;
  /** Nome do orquestrador para o usuário. Padrão: "Assistente". */
  agentName?: string;
  /** Instruções do orquestrador, somadas às regras de orquestração. */
  systemPrompt?: PodConfig<TCtx>['instructions'];
  /** Instruções comuns a todos os agentes (orquestrador e especialistas). */
  instructions?: PodConfig<TCtx>['instructions'];
  /** Instruções extras para todo especialista. */
  workerInstructions?: string;
  context?: PodConfig<TCtx>['context'];
  /** Capacidades que o orquestrador usa direto. Padrão: todas as consultas. */
  orchestratorCapabilities?: CapabilitySelector | CapabilitySelector[];
  /** Tipos que um plano aprovado libera. Padrão: create, update, action. */
  planCovers?: CapabilityKind[];
  /** O plano também libera ações de risco alto. Padrão: não. */
  planCoversHighRisk?: boolean;
  /** Especialistas fixos, além dos criados sob demanda (o orquestrador pode transferir para eles). */
  agents?: AgentConfig<TCtx>[];
  maxTurns?: number;
  maxHistoryMessages?: number;
  maxWorkers?: number;
  /**
   * Operadores da empresa: o orquestrador vira o operador-chefe (nome,
   * persona e restrições vêm do cadastro), conhece a equipe e pode acionar
   * cada um ou propor novos.
   */
  operators?: OrchestratorOperators<TCtx>;
}

const ORCHESTRATION_RULES =
  'Você coordena o trabalho dentro da aplicação.\n' +
  '- Perguntas: responda usando as ferramentas de consulta direto.\n' +
  '- Para mudar alguma coisa: use buscar_capacidades para achar as ações certas (nunca invente nomes de ação).\n' +
  '- Pedido com duas ou mais alterações: chame propor_plano com os passos e as ações de cada um, para o usuário aprovar tudo de uma vez. ' +
  'Conte as repetições em "vezes" (ex.: renomear 3 fases = vezes 3). Depois de aprovado, delegue.\n' +
  '- Para executar: chame delegar_tarefa com um objetivo completo (inclua IDs e dados que você já levantou) e as ações necessárias. ' +
  'Um especialista é criado, faz o trabalho e devolve um resumo; então responda ao usuário com o resultado.\n' +
  '- Exclusões e mensagens para clientes pedem aprovação uma a uma, mesmo dentro de um plano.\n' +
  '- Se o usuário recusar um plano ou uma ação, não tente de novo: pergunte o que ele prefere.';

/**
 * Pod com um orquestrador que consulta direto, propõe planos e cria
 * especialistas sob demanda, cada um só com as ações da tarefa.
 */
export function createOrchestrator<TCtx extends object = ServerContext>(config: OrchestratorConfig<TCtx>): Pod<TCtx> {
  const titles = new Map(config.capabilities.map((c) => [c.name, c.title ?? c.name]));
  const meta = orchestratorTools(new Set(config.capabilities.map((c) => c.name)), titles);
  const team = config.operators ? operatorTools(config.operators) : undefined;
  const orchestrator: AgentConfig<TCtx> = {
    id: 'orquestrador',
    name: config.agentName ?? 'Assistente',
    ...(team ? { operatorId: CHIEF_OPERATOR_ID } : {}),
    model: config.model,
    ...(config.settings ? { settings: config.settings } : {}),
    systemPrompt: async (args: PromptArgs<TCtx>) => {
      const own = typeof config.systemPrompt === 'function' ? await config.systemPrompt(args) : config.systemPrompt;
      const identity = team ? await teamPrompt(config.operators!, team.tenantOf(args.ctx), args.ctx) : undefined;
      return [ORCHESTRATION_RULES, identity, own].filter(Boolean).join('\n\n');
    },
    tools: [meta.search, meta.delegate, meta.plan, ...(team ? [team.call, team.propose] : [])] as DolfinhosTool<TCtx>[],
    capabilities: config.orchestratorCapabilities ?? { kinds: ['read'] },
    ...(config.agents?.length ? { handoffs: config.agents.map((a) => a.id) } : {}),
  };

  return createPod<TCtx>({
    name: config.name,
    entryAgentId: orchestrator.id,
    capabilities: config.capabilities,
    agents: [orchestrator, ...(config.agents ?? [])],
    maxTurns: config.maxTurns ?? 20,
    ...(config.maxHistoryMessages ? { maxHistoryMessages: config.maxHistoryMessages } : {}),
    ...(config.instructions ? { instructions: config.instructions } : {}),
    ...(config.context ? { context: config.context } : {}),
    orchestration: {
      workerModel: config.workerModel ?? config.model,
      ...(config.workerSettings ? { workerSettings: config.workerSettings } : {}),
      planCovers: config.planCovers ?? ['create', 'update', 'action'],
      ...(config.planCoversHighRisk ? { planCoversHighRisk: true } : {}),
      maxWorkers: config.maxWorkers ?? 5,
      completeTool: meta.complete,
      ...(config.workerInstructions ? { workerInstructions: config.workerInstructions } : {}),
    },
  });
}

/** Monta o agente de um especialista a partir da especificação guardada na sessão. */
export function buildWorker<TCtx extends object>(pod: Pod<TCtx>, spec: DynamicAgentSpec): AgentConfig<TCtx> {
  const orchestration = pod.orchestration!;
  const chosen = pod.catalog.filter((t) => spec.capabilities.includes(t.name));
  const tags = new Set(chosen.flatMap((t) => t.tags ?? []));
  // Consultas da mesma área, para o especialista achar IDs sem voltar ao orquestrador.
  const reads = pod.catalog.filter((t) => t.kind === 'read' && !spec.capabilities.includes(t.name) && (t.tags ?? []).some((tag) => tags.has(tag)));
  return {
    id: spec.id,
    name: spec.name,
    ...(spec.operatorId ? { operatorId: spec.operatorId } : {}),
    ...(spec.maxActions ? { maxActions: spec.maxActions } : {}),
    model: orchestration.workerModel,
    ...(orchestration.workerSettings ? { settings: orchestration.workerSettings } : {}),
    systemPrompt: [
      spec.operatorId
        ? `Você é "${spec.name}", operador da equipe, acionado pelo chefe para esta tarefa: ${spec.objective}`
        : `Você é "${spec.name}", um especialista criado pelo orquestrador para esta tarefa: ${spec.objective}`,
      spec.instructions ? `Instruções: ${spec.instructions}` : '',
      orchestration.workerInstructions ?? '',
      'Use só as ferramentas que recebeu; busque IDs com as consultas antes de alterar e confira o resultado depois de criar algo. ' +
        'Chame a ferramenta de alteração direto: a aprovação, quando for preciso, aparece para o usuário na tela. ' +
        'Resultado com rejectedBy "user" quer dizer que o usuário recusou: não tente de novo. ' +
        'Ao terminar, ou se não conseguir continuar, chame concluir_tarefa com um resumo do que fez e do que ficou pendente.',
    ]
      .filter(Boolean)
      .join('\n'),
    tools: [...chosen, ...reads, orchestration.completeTool as DolfinhosTool<TCtx>],
  };
}
