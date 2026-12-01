import type { Actor, PolicyRuleData } from './policy.js';
import type { AuditEntry } from './run.js';

/**
 * O que cada empresa ajusta sem mexer no código: regras de autonomia (por
 * cima das da aplicação) e preferências de comportamento em texto livre.
 */
/** Automação escrita pela empresa: quando o evento acontecer, o assistente faz o que a instrução pede. */
export interface TenantAutomation {
  id: string;
  /** Evento declarado pela aplicação (ex.: `card.phase_entered`). */
  event: string;
  /** O que fazer, em linguagem natural. */
  instruction: string;
  enabled?: boolean;
  description?: string;
}

export interface TenantSettings {
  rules: PolicyRuleData[];
  automations?: TenantAutomation[];
  /** Limite de gasto com IA por mês (na moeda de `pricing`). Ao passar, novas execuções param. */
  budget?: { monthly: number };
  /** Preferências e instruções da empresa ("respostas curtas", "nunca prometa prazo"). */
  instructions?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface SettingsStore {
  get(tenantId: string): Promise<TenantSettings | null>;
  set(tenantId: string, settings: TenantSettings): Promise<TenantSettings>;
}

/** Uma linha do registro de auditoria: a decisão do core mais quem, onde e em que conversa. */
export interface AuditRecord extends AuditEntry {
  id: string;
  tenantId: string | null;
  actor: Actor | null;
  channel: string | null;
  sessionId: string;
  runId: string;
}

export interface AuditQuery {
  tenantId: string | null;
  sessionId?: string;
  capability?: string;
  /** Registros anteriores a esta data (ISO), para paginar. */
  before?: string;
  /** Padrão: 50, máximo 500. */
  limit?: number;
}

export interface AuditStore {
  append(record: AuditRecord): Promise<void>;
  /** Mais recentes primeiro. */
  list(query: AuditQuery): Promise<AuditRecord[]>;
}

/** Limite de uma consulta de auditoria: inteiro de 1 a 500 (padrão 50). */
export function auditLimit(value: number | undefined) {
  const n = Math.floor(Number(value ?? 50));
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), 500) : 50;
}

export function createInMemorySettingsStore(): SettingsStore {
  const settings = new Map<string, TenantSettings>();
  return {
    async get(tenantId) {
      const value = settings.get(tenantId);
      return value ? structuredClone(value) : null;
    },
    async set(tenantId, value) {
      const saved = { ...structuredClone(value), updatedAt: new Date().toISOString() };
      settings.set(tenantId, saved);
      return structuredClone(saved);
    },
  };
}

export function createInMemoryAuditStore(): AuditStore {
  const records: AuditRecord[] = [];
  return {
    async append(record) {
      records.push(structuredClone(record));
    },
    async list(query) {
      const limit = auditLimit(query.limit);
      return records
        .filter(
          (r) =>
            r.tenantId === query.tenantId &&
            (!query.sessionId || r.sessionId === query.sessionId) &&
            (!query.capability || r.capability === query.capability) &&
            (!query.before || r.at < query.before),
        )
        .sort((a, b) => (a.at < b.at ? 1 : -1))
        .slice(0, limit)
        .map((r) => structuredClone(r));
    },
  };
}
