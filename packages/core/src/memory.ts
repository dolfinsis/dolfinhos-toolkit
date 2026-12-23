import type { ModelMessage } from 'ai';
import type { ApprovedPlan, DynamicAgentSpec } from './orchestrator.js';
import type { Actor } from './policy.js';

/** Chamada de tool aguardando processamento (aprovação ou fila do mesmo passo). */
export interface QueuedToolCall {
  agentId: string;
  toolCallId: string;
  toolName: string;
  input: unknown;
}

export interface PendingApproval {
  executionId: string;
  call: QueuedToolCall;
  /** Texto do `approvalSummary` da tool, mostrado no card de aprovação. */
  summary?: string;
  /** Quando o pedido nasceu: depois de `approvalTtlMs`, aprovar não executa. */
  createdAt?: string;
  /** Marca da capacidade no pedido (nome, tipo, risco e parâmetros): se mudar, a aprovação não vale. */
  fingerprint?: string;
  /** Chamadas do mesmo passo do modelo que vêm depois da que pausou. */
  queue: QueuedToolCall[];
  /** Handoff pedido no mesmo passo, aplicado depois que a fila esvaziar. */
  handoff?: { targetAgentId: string; fromAgentId: string; reason?: string; quiet?: boolean };
}

export interface SessionState {
  id: string;
  /** Dono da sessão. O servidor confere contra o contexto seguro a cada uso. */
  tenantId: string | null;
  userId: string | null;
  activeAgentId: string;
  messages: ModelMessage[];
  pending: PendingApproval | null;
  /** Especialistas criados pelo orquestrador nesta sessão. */
  agents?: DynamicAgentSpec[];
  /** Plano aprovado em andamento (vale até a próxima mensagem do usuário). */
  plan?: ApprovedPlan | null;
  /** Quem conversa nesta sessão e por onde (para a caixa de aprovações retomar como ele). */
  actor?: Actor | null;
  channel?: string | null;
  /** Qual pod atende a sessão (clientes com mais de um, ex.: painel e bot). */
  pod?: string;
  /** Dados da aplicação sobre a sessão (ex.: conversa, contato), mostrados na caixa de aprovações. */
  meta?: Record<string, unknown> | null;
  /**
   * Até quando uma execução em andamento "segura" a sessão (ISO). Outra
   * requisição recebe 409 nesse intervalo; se o processo cair, expira sozinho.
   */
  runningUntil: string | null;
  /** Incrementa a cada gravação; usado para evitar escrita concorrente. */
  version: number;
  createdAt: string;
  updatedAt: string;
}

export class SessionConflictError extends Error {
  constructor(sessionId: string) {
    super(`A sessão ${sessionId} foi alterada por outra requisição.`);
    this.name = 'SessionConflictError';
  }
}

export interface MemoryAdapter {
  load(sessionId: string): Promise<SessionState | null>;
  /**
   * Grava o estado se a versão no armazenamento ainda for `expectedVersion`
   * (0 = sessão nova). Lança `SessionConflictError` caso contrário.
   * Retorna o estado gravado, com `version` e `updatedAt` atualizados.
   */
  save(state: SessionState, expectedVersion: number): Promise<SessionState>;
  delete(sessionId: string): Promise<void>;
  /** Sessões de atores de serviço de uma empresa com aprovação pendente, mais recentes primeiro (caixa de aprovações). */
  listPending?(tenantId: string | null, limit: number): Promise<SessionState[]>;
}

/** Adaptador em memória do processo. Bom para testes e desenvolvimento. */
export function createInMemoryAdapter(): MemoryAdapter {
  const sessions = new Map<string, SessionState>();
  const clone = <T>(value: T): T => structuredClone(value);

  return {
    async load(sessionId) {
      const state = sessions.get(sessionId);
      return state ? clone(state) : null;
    },
    async save(state, expectedVersion) {
      const current = sessions.get(state.id);
      if ((current?.version ?? 0) !== expectedVersion) throw new SessionConflictError(state.id);
      const saved = { ...clone(state), version: expectedVersion + 1, updatedAt: new Date().toISOString() };
      sessions.set(state.id, saved);
      return clone(saved);
    },
    async delete(sessionId) {
      sessions.delete(sessionId);
    },
    async listPending(tenantId, limit) {
      return [...sessions.values()]
        .filter((s) => s.tenantId === tenantId && s.pending && s.actor?.type === 'service')
        .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
        .slice(0, limit)
        .map(clone);
    },
  };
}
