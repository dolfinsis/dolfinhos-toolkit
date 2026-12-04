import type { Actor } from './policy.js';

/** Preço de um modelo por milhão de tokens, na moeda escolhida em `pricing.currency`. */
export interface ModelPrice {
  input: number;
  output: number;
  /** Entrada lida do cache (padrão: o mesmo de `input`). */
  cachedInput?: number;
}

export interface Pricing {
  /** Ex.: `USD`, `BRL`. Só aparece nas telas; o cálculo não converte. */
  currency: string;
  /** Por id de modelo: `provedor:modelo` ou só `modelo`. */
  models: Record<string, ModelPrice>;
  /**
   * Preço de um modelo que não está na tabela. Sem ele, esse uso não entra no
   * custo nem no limite mensal: use o preço do modelo mais caro que você usa.
   */
  fallback?: ModelPrice;
}

/** Uso de um modelo numa execução. */
export interface UsageRecord {
  id: string;
  at: string;
  tenantId: string | null;
  sessionId: string;
  runId: string;
  pod: string;
  channel: string | null;
  actor: Actor | null;
  model: string;
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  /** `null` quando o modelo não tem preço configurado. */
  cost: number | null;
  /** Operador cadastrado que fez as chamadas. */
  operatorId?: string | null;
}

export interface UsageQuery {
  tenantId: string | null;
  /** ISO, inclusivo. */
  from: string;
  /** ISO, exclusivo. */
  to: string;
  /** Só o uso deste operador. */
  operatorId?: string;
}

export interface UsageTotals {
  runs: number;
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  cost: number;
  /** Chamadas de modelos sem preço configurado (o custo delas não entra em `cost`). */
  unpricedCalls: number;
}

export interface UsageSummary {
  total: UsageTotals;
  /** Dia no fuso UTC (`AAAA-MM-DD`). */
  byDay: Array<UsageTotals & { day: string }>;
  byModel: Array<UsageTotals & { model: string }>;
  byChannel: Array<UsageTotals & { channel: string }>;
  /** Só o uso de operadores cadastrados. */
  byOperator?: Array<UsageTotals & { operatorId: string }>;
}

export interface UsageStore {
  append(records: UsageRecord[]): Promise<void>;
  summary(query: UsageQuery): Promise<UsageSummary>;
  /** Só o custo do período (mais barato que `summary`; usado no limite mensal). */
  totalCost?(query: UsageQuery): Promise<number>;
}

/** Preço do modelo: primeiro pelo id completo, depois só pelo nome (sem o provedor). */
export function priceOf(pricing: Pricing | undefined, model: string): ModelPrice | undefined {
  if (!pricing) return undefined;
  return pricing.models[model] ?? pricing.models[model.slice(model.indexOf(':') + 1)] ?? pricing.fallback;
}

/** Custo do uso, ou `null` sem preço. Tokens em cache pagam o preço de cache. */
export function costOf(price: ModelPrice | undefined, usage: { inputTokens: number; cachedInputTokens: number; outputTokens: number }) {
  if (!price) return null;
  const cached = Math.min(usage.cachedInputTokens, usage.inputTokens);
  return ((usage.inputTokens - cached) * price.input + cached * (price.cachedInput ?? price.input) + usage.outputTokens * price.output) / 1_000_000;
}

const emptyTotals = (): UsageTotals => ({ runs: 0, calls: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, cost: 0, unpricedCalls: 0 });

/** Soma registros num resumo (usado pelo armazenamento em memória e em testes). */
export function summarizeUsage(records: UsageRecord[]): UsageSummary {
  const total = emptyTotals();
  const groups = { day: new Map<string, UsageTotals>(), model: new Map<string, UsageTotals>(), channel: new Map<string, UsageTotals>(), operatorId: new Map<string, UsageTotals>() };
  const runs = {
    total: new Set<string>(),
    day: new Map<string, Set<string>>(),
    model: new Map<string, Set<string>>(),
    channel: new Map<string, Set<string>>(),
    operatorId: new Map<string, Set<string>>(),
  };
  const add = (t: UsageTotals, r: UsageRecord) => {
    t.calls += r.calls;
    t.inputTokens += r.inputTokens;
    t.cachedInputTokens += r.cachedInputTokens;
    t.outputTokens += r.outputTokens;
    if (r.cost === null) t.unpricedCalls += r.calls;
    else t.cost += r.cost;
  };
  for (const r of records) {
    add(total, r);
    runs.total.add(r.runId);
    const keys = { day: r.at.slice(0, 10), model: r.model, channel: r.channel ?? 'app', operatorId: r.operatorId ?? null };
    for (const dim of ['day', 'model', 'channel', 'operatorId'] as const) {
      const key = keys[dim];
      if (key === null) continue;
      if (!groups[dim].has(key)) groups[dim].set(key, emptyTotals());
      add(groups[dim].get(key)!, r);
      if (!runs[dim].has(key)) runs[dim].set(key, new Set());
      runs[dim].get(key)!.add(r.runId);
    }
  }
  total.runs = runs.total.size;
  const list = <K extends 'day' | 'model' | 'channel' | 'operatorId'>(dim: K) =>
    [...groups[dim].entries()].map(([key, t]) => ({ ...t, runs: runs[dim].get(key)!.size, [dim]: key }) as UsageTotals & Record<K, string>);
  return {
    total,
    byDay: list('day').sort((a, b) => a.day.localeCompare(b.day)),
    byModel: list('model').sort((a, b) => b.cost - a.cost || b.calls - a.calls),
    byChannel: list('channel').sort((a, b) => b.cost - a.cost || b.calls - a.calls),
    byOperator: list('operatorId').sort((a, b) => b.cost - a.cost || b.calls - a.calls),
  };
}

const matches = (r: UsageRecord, q: UsageQuery) =>
  r.tenantId === q.tenantId && r.at >= q.from && r.at < q.to && (q.operatorId === undefined || r.operatorId === q.operatorId);

/** Armazenamento de uso em memória (testes e protótipos). */
export function createInMemoryUsageStore(): UsageStore {
  const records: UsageRecord[] = [];
  return {
    async append(list) {
      records.push(...list.map((r) => ({ ...r })));
    },
    async summary(q) {
      return summarizeUsage(records.filter((r) => matches(r, q)));
    },
    async totalCost(q) {
      return records.filter((r) => matches(r, q)).reduce((sum, r) => sum + (r.cost ?? 0), 0);
    },
  };
}
