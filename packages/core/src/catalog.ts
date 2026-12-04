import { CHIEF_OPERATOR_ID, type Operator } from './operators.js';
import { selectCapabilities } from './pod.js';
import { capabilityInfo } from './policy.js';
import { toolJsonSchema, type CapabilityKind, type DolfinhosTool, type RiskLevel } from './tool.js';

/**
 * Diferença de capacidades entre uma subida e outra da aplicação: o que
 * entrou, saiu ou mudou de tipo, risco ou parâmetros. As capacidades valem
 * para a aplicação toda (não por empresa), então o histórico fica aqui e não
 * na auditoria de cada empresa.
 */
export interface CatalogSnapshotEntry {
  kind: CapabilityKind;
  risk: RiskLevel;
  /** Resumo da estrutura dos parâmetros (sem as descrições): muda quando um campo entra, sai ou muda de tipo. */
  parameters: string;
}

export interface CatalogChanged {
  name: string;
  fields: Array<'kind' | 'risk' | 'parameters'>;
  before: { kind: CapabilityKind; risk: RiskLevel };
  after: { kind: CapabilityKind; risk: RiskLevel };
}

export interface CatalogDiff {
  at: string;
  added: string[];
  removed: string[];
  changed: CatalogChanged[];
}

export interface CatalogState {
  /** Quando a foto atual foi tirada. */
  at: string;
  entries: Record<string, CatalogSnapshotEntry>;
  /** Diferenças das últimas subidas, mais recentes primeiro. */
  history: CatalogDiff[];
}

export interface CatalogStore {
  get(): Promise<CatalogState | null>;
  set(state: CatalogState): Promise<void>;
  migrate?(): Promise<void>;
}

export const CATALOG_HISTORY = 20;

/** FNV-1a: curto, estável e sem depender de `crypto` (o core roda em qualquer lugar). */
function hash(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** JSON com chaves em ordem e sem textos de ajuda, para comparar só a estrutura. */
function structure(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(structure);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .filter((k) => k !== 'description' && k !== 'title' && k !== 'examples')
      .sort()
      .map((k) => [k, structure((value as Record<string, unknown>)[k])]),
  );
}

export function catalogEntries(tools: ReadonlyArray<DolfinhosTool<any>>): Record<string, CatalogSnapshotEntry> {
  const entries: Record<string, CatalogSnapshotEntry> = {};
  for (const tool of tools) {
    const info = capabilityInfo(tool);
    entries[tool.name] = { kind: info.kind, risk: info.risk, parameters: hash(JSON.stringify(structure(toolJsonSchema(tool.parameters)))) };
  }
  return entries;
}

export function diffCatalog(before: Record<string, CatalogSnapshotEntry>, after: Record<string, CatalogSnapshotEntry>, at: string): CatalogDiff {
  const changed: CatalogChanged[] = [];
  for (const [name, next] of Object.entries(after)) {
    const prev = before[name];
    if (!prev) continue;
    const fields = (['kind', 'risk', 'parameters'] as const).filter((f) => prev[f] !== next[f]);
    if (fields.length) changed.push({ name, fields: [...fields], before: { kind: prev.kind, risk: prev.risk }, after: { kind: next.kind, risk: next.risk } });
  }
  return {
    at,
    added: Object.keys(after).filter((n) => !before[n]).sort(),
    removed: Object.keys(before).filter((n) => !after[n]).sort(),
    changed: changed.sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export const isEmptyDiff = (d: CatalogDiff) => !d.added.length && !d.removed.length && !d.changed.length;

/**
 * Compara as capacidades de agora com a última foto e guarda. Na primeira
 * vez só tira a foto. Devolve a diferença, ou `null` se nada mudou.
 */
export async function syncCatalog(store: CatalogStore, tools: ReadonlyArray<DolfinhosTool<any>>, now = new Date()): Promise<CatalogDiff | null> {
  const entries = catalogEntries(tools);
  const at = now.toISOString();
  const current = await store.get();
  if (!current) {
    await store.set({ at, entries, history: [] });
    return null;
  }
  const diff = diffCatalog(current.entries, entries, at);
  if (isEmptyDiff(diff)) return null;
  await store.set({ at, entries, history: [diff, ...current.history].slice(0, CATALOG_HISTORY) });
  return diff;
}

export interface OperatorCatalogIssue {
  operatorId: string;
  /** Nenhuma ação de agora combina com o que o operador pode usar. */
  empty: boolean;
  /** Ações citadas pelo nome que não existem mais. */
  missing: string[];
}

/** Operadores que perderam ações (o chefe usa todas e nunca entra aqui). */
export function operatorCatalogIssues(operators: ReadonlyArray<Pick<Operator, 'id' | 'capabilities'>>, tools: ReadonlyArray<DolfinhosTool<any>>): OperatorCatalogIssue[] {
  const names = new Set(tools.map((t) => t.name));
  const issues: OperatorCatalogIssue[] = [];
  for (const op of operators) {
    if (op.id === CHIEF_OPERATOR_ID || !op.capabilities.length) continue;
    const missing = op.capabilities.flatMap((s) => (s.names ?? []).filter((n) => !n.endsWith('*') && !names.has(n)));
    const empty = selectCapabilities([...tools], op.capabilities).length === 0;
    if (empty || missing.length) issues.push({ operatorId: op.id, empty, missing: [...new Set(missing)].sort() });
  }
  return issues;
}

export function createInMemoryCatalogStore(): CatalogStore {
  let state: CatalogState | null = null;
  return {
    async get() {
      return state ? structuredClone(state) : null;
    },
    async set(next) {
      state = structuredClone(next);
    },
  };
}
