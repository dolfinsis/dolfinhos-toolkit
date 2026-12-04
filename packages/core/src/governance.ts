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

/** Tarefa recorrente da empresa: no horário da agenda, o assistente (ou um operador) faz o que a instrução pede. */
export interface TenantSchedule {
  id: string;
  /** Cron de 5 campos, no fuso `timeZone` (ex.: `0 8 * * 1-5`: dias úteis às 8h). */
  cron: string;
  /** Padrão: `America/Sao_Paulo`. */
  timeZone?: string;
  instruction: string;
  /** Operador que faz o trabalho (padrão: o chefe decide). */
  operator?: string;
  enabled?: boolean;
  description?: string;
  /** Guarda o resultado como relatório (texto, tabelas e gráficos) para a equipe ler. */
  report?: boolean;
}

/** Provedor e modelo de cada papel que a empresa escolheu (com a chave dela). */
export interface TenantModelConfig {
  provider: string;
  models: Record<string, string>;
}

export interface TenantSettings {
  rules: PolicyRuleData[];
  /** Escolha de provedor e modelos (gravada pela tela de modelos, não por `settings.set`). */
  ai?: TenantModelConfig;
  automations?: TenantAutomation[];
  schedules?: TenantSchedule[];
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
  /**
   * Muda só as chaves dadas, de uma vez (`null` remove a chave). Telas
   * diferentes gravam partes diferentes sem apagar o que a outra salvou.
   */
  patch?(tenantId: string, changes: Partial<Record<keyof TenantSettings, unknown>>): Promise<TenantSettings>;
}

/** Aplica mudanças parciais: com `patch` no armazenamento, de forma atômica; sem, lendo e gravando. */
export async function patchSettings(store: SettingsStore, tenantId: string, changes: Partial<Record<keyof TenantSettings, unknown>>): Promise<TenantSettings> {
  if (store.patch) return store.patch(tenantId, changes);
  const next: Record<string, unknown> = { ...((await store.get(tenantId)) ?? { rules: [] }) };
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return store.set(tenantId, next as unknown as TenantSettings);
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

/** Ações de um operador num período, pela auditoria. */
export interface OperatorActivity {
  operatorId: string;
  /** Ações registradas (consultas só entram com `auditReads`). */
  actions: number;
  /** Liberadas pela política sem perguntar. */
  auto: number;
  approved: number;
  rejected: number;
  /** Barradas pela política ou por um limite. */
  denied: number;
  /** Ações que falharam ao rodar. */
  errors: number;
}

export interface AuditStore {
  append(record: AuditRecord): Promise<void>;
  /** Mais recentes primeiro. */
  list(query: AuditQuery): Promise<AuditRecord[]>;
  /** Ações por operador no período (`from` inclusivo, `to` exclusivo, ISO). */
  activity?(query: { tenantId: string | null; from: string; to: string }): Promise<OperatorActivity[]>;
}

/** Soma os registros por operador (registros sem operador ficam de fora). */
export function summarizeActivity(records: Pick<AuditRecord, 'operatorId' | 'decision' | 'status'>[]): OperatorActivity[] {
  const by = new Map<string, OperatorActivity>();
  for (const r of records) {
    if (!r.operatorId) continue;
    const a = by.get(r.operatorId) ?? { operatorId: r.operatorId, actions: 0, auto: 0, approved: 0, rejected: 0, denied: 0, errors: 0 };
    a.actions++;
    if (r.decision === 'auto' || r.decision === 'approved' || r.decision === 'rejected' || r.decision === 'denied') a[r.decision]++;
    if (r.status === 'error') a.errors++;
    by.set(r.operatorId, a);
  }
  return [...by.values()].sort((a, b) => b.actions - a.actions);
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
    async patch(tenantId, changes) {
      const next: Record<string, unknown> = { rules: [], ...structuredClone(settings.get(tenantId) ?? {}) };
      for (const [key, value] of Object.entries(changes)) {
        if (value === null) delete next[key];
        else next[key] = structuredClone(value);
      }
      const saved = { ...(next as unknown as TenantSettings), updatedAt: new Date().toISOString() };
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
    async activity(query) {
      return summarizeActivity(records.filter((r) => r.tenantId === query.tenantId && r.at >= query.from && r.at < query.to));
    },
  };
}
