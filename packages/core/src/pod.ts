import type { LanguageModel } from 'ai';
import type { OrchestrationConfig } from './orchestrator.js';
import { HANDOFF_PREFIX, type CapabilityKind, type DolfinhosTool, type ScreenContext, type ServerContext } from './tool.js';

/**
 * Escolhe capacidades do catálogo por características, em vez de listar
 * tools uma a uma. Critérios combinam com E; valores de um critério, com OU.
 */
export interface CapabilitySelector {
  /** Nomes; aceita `*` no fim. */
  names?: string[];
  kinds?: CapabilityKind[];
  tags?: string[];
  entities?: string[];
  /** Exclui por nome (aceita `*` no fim). */
  exclude?: string[];
}

export interface PromptArgs<TCtx extends object> {
  ctx: TCtx;
  screen: ScreenContext;
}

/** Um valor fixo ou calculado por pedido (ex.: o modelo com a chave de API da empresa). */
export type Resolvable<T, TCtx extends object> = T | ((args: PromptArgs<TCtx>) => T | Promise<T>);

/** Parâmetros de geração repassados ao `streamText` do AI SDK. */
export interface AgentModelSettings {
  temperature?: number;
  maxOutputTokens?: number;
  topP?: number;
  providerOptions?: Record<string, Record<string, any>>;
}

export interface AgentConfig<TCtx extends object = ServerContext> {
  /** Identificador estável (letras, números, `_` e `-`). */
  id: string;
  name: string;
  /** Usada para os outros agentes saberem quando transferir para este. */
  description?: string;
  /** Operador cadastrado que este agente representa (para a interface mostrar o rosto dele). */
  operatorId?: string;
  /** Máximo de ações (tudo que não é consulta) por execução. */
  maxActions?: number;
  /** Modelo fixo, ou escolhido a cada execução (ex.: o modelo configurado no produto). */
  model: Resolvable<LanguageModel, TCtx>;
  systemPrompt: Resolvable<string, TCtx>;
  tools?: DolfinhosTool<TCtx>[];
  /** Capacidades do catálogo do pod, escolhidas por característica. Somam-se a `tools`. */
  capabilities?: CapabilitySelector | CapabilitySelector[];
  /** Ids dos agentes para os quais este pode transferir a conversa. */
  handoffs?: string[];
  settings?: Resolvable<AgentModelSettings, TCtx>;
}

export interface PodConfig<TCtx extends object = ServerContext> {
  name: string;
  /** Catálogo de capacidades (ex.: descobertas da aplicação), usado pelos seletores dos agentes. */
  capabilities?: DolfinhosTool<TCtx>[];
  agents: AgentConfig<TCtx>[];
  entryAgentId: string;
  /** Instruções comuns a todos os agentes do pod. */
  instructions?: Resolvable<string, TCtx>;
  /**
   * Busca dados do backend para injetar no prompt (ex.: o negócio aberto na
   * tela, carregado com as permissões do usuário). Roda uma vez por execução.
   */
  context?: (args: PromptArgs<TCtx>) => unknown | Promise<unknown>;
  /** Limite de chamadas ao modelo por mensagem, contando handoffs. Padrão: 8. */
  maxTurns?: number;
  /** Quantas mensagens do histórico vão para o modelo. Padrão: 60. */
  maxHistoryMessages?: number;
  /**
   * Quando a janela corta o histórico, mantém no começo a mensagem mais longa
   * do usuário entre as cortadas (em geral o pedido com o conteúdo). Padrão: sim.
   */
  keepMainRequest?: boolean;
  /** Liga a criação de especialistas sob demanda (use `createOrchestrator`). */
  orchestration?: OrchestrationConfig;
  /** Por quanto tempo um pedido de aprovação vale. Depois disso, aprovar vira recusa. Padrão: 7 dias. */
  approvalTtlMs?: number;
}

export interface Pod<TCtx extends object = ServerContext> {
  readonly kind: 'dolfinhos.pod';
  name: string;
  entryAgentId: string;
  maxTurns: number;
  approvalTtlMs: number;
  maxHistoryMessages: number;
  keepMainRequest: boolean;
  instructions?: Resolvable<string, TCtx>;
  context?: (args: PromptArgs<TCtx>) => unknown | Promise<unknown>;
  agents: ReadonlyMap<string, AgentConfig<TCtx>>;
  /** Catálogo completo de capacidades (para busca e especialistas dinâmicos). */
  catalog: DolfinhosTool<TCtx>[];
  orchestration?: OrchestrationConfig;
}

const AGENT_ID = /^[a-zA-Z0-9_-]{1,48}$/;

export function createPod<TCtx extends object = ServerContext>(config: PodConfig<TCtx>): Pod<TCtx> {
  const agents = new Map<string, AgentConfig<TCtx>>();
  for (const agent of config.agents) {
    if (!AGENT_ID.test(agent.id)) throw new Error(`Id de agente inválido: "${agent.id}".`);
    if (agents.has(agent.id)) throw new Error(`Agente duplicado no pod "${config.name}": "${agent.id}".`);
    const selected = agent.capabilities ? selectCapabilities(config.capabilities ?? [], agent.capabilities) : [];
    const own = agent.tools ?? [];
    const tools = [...own, ...selected.filter((t) => !own.some((o) => o.name === t.name))];
    agents.set(agent.id, { ...agent, tools });
  }

  if (!agents.has(config.entryAgentId)) {
    throw new Error(`entryAgentId "${config.entryAgentId}" não existe no pod "${config.name}".`);
  }

  for (const agent of agents.values()) {
    for (const target of agent.handoffs ?? []) {
      if (!agents.has(target)) {
        throw new Error(`Agente "${agent.id}" tem handoff para "${target}", que não existe no pod.`);
      }
      if (target === agent.id) throw new Error(`Agente "${agent.id}" não pode transferir para si mesmo.`);
    }
    const names = new Set<string>();
    for (const tool of agent.tools ?? []) {
      if (tool.type !== 'dolfinhos.tool') {
        throw new Error(`Agente "${agent.id}": use defineTool() para criar a tool "${String(tool.name)}".`);
      }
      if (names.has(tool.name)) throw new Error(`Agente "${agent.id}" tem a tool "${tool.name}" duplicada.`);
      names.add(tool.name);
    }
  }

  const maxTurns = config.maxTurns ?? 8;
  if (!Number.isInteger(maxTurns) || maxTurns < 1) throw new Error('maxTurns deve ser um inteiro >= 1.');
  const approvalTtlMs = config.approvalTtlMs ?? 7 * 24 * 60 * 60 * 1000;
  if (!(approvalTtlMs > 0)) throw new Error('approvalTtlMs deve ser maior que zero.');

  return {
    kind: 'dolfinhos.pod',
    name: config.name,
    entryAgentId: config.entryAgentId,
    maxTurns,
    approvalTtlMs,
    maxHistoryMessages: config.maxHistoryMessages ?? 60,
    keepMainRequest: config.keepMainRequest ?? true,
    instructions: config.instructions,
    context: config.context,
    agents,
    catalog: config.capabilities ?? [],
    ...(config.orchestration ? { orchestration: config.orchestration } : {}),
  };
}

const byName = (patterns: string[], name: string) => patterns.some((p) => (p.endsWith('*') ? name.startsWith(p.slice(0, -1)) : p === name));

/** Capacidades do catálogo que casam com algum dos seletores. */
export function selectCapabilities<T extends Pick<DolfinhosTool<any>, 'name' | 'kind' | 'tags' | 'entity'>>(
  catalog: T[],
  selectors: CapabilitySelector | CapabilitySelector[],
): T[] {
  const list = Array.isArray(selectors) ? selectors : [selectors];
  return catalog.filter((tool) =>
    list.some(
      (s) =>
        (!s.names || byName(s.names, tool.name)) &&
        (!s.kinds || s.kinds.includes(tool.kind ?? 'action')) &&
        (!s.tags || s.tags.some((t) => tool.tags?.includes(t))) &&
        (!s.entities || (tool.entity !== undefined && s.entities.includes(tool.entity))) &&
        !(s.exclude && byName(s.exclude, tool.name)),
    ),
  );
}

export function handoffToolName(agentId: string) {
  return `${HANDOFF_PREFIX}${agentId}`;
}

/** Valor fixo ou calculado a partir do contexto da execução. */
export async function resolveValue<T, TCtx extends object>(value: Resolvable<T, TCtx>, args: PromptArgs<TCtx>): Promise<T> {
  return typeof value === 'function' ? (value as (a: PromptArgs<TCtx>) => T | Promise<T>)(args) : value;
}

export async function resolvePrompt<TCtx extends object>(
  value: Resolvable<string, TCtx> | undefined,
  args: PromptArgs<TCtx>,
): Promise<string | undefined> {
  return typeof value === 'function' ? value(args) : value;
}
