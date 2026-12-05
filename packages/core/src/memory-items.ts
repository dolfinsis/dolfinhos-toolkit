import { z } from 'zod';
import { normalizeText, searchTerms, type KnowledgeAudience } from './knowledge.js';
import type { PolicyMatch, PolicyRuleData } from './policy.js';

/**
 * Memória de processos: o que a equipe aprendeu e quer que os operadores sigam.
 * - `procedure`: passo a passo de uma tarefa (vira plano sugerido).
 * - `restriction`: o que nunca fazer (prompt e, com `deny`, regra de política garantida).
 * - `preference`: como alguém gosta que as coisas sejam feitas.
 * - `episode`: resumo do que foi feito (gravado sozinho ao fim das execuções).
 */
export const MEMORY_KINDS = ['procedure', 'restriction', 'preference', 'episode'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

/**
 * A quem a memória vale: a empresa toda (`tenant`, id vazio), um operador,
 * uma pessoa da equipe (`user`) ou um cliente (`contact`).
 */
export interface MemoryScope {
  type: string;
  id: string;
  /** Nome para mostrar nas telas. */
  label?: string;
}

export const TENANT_SCOPE: MemoryScope = { type: 'tenant', id: '' };

export type MemoryStatus = 'proposed' | 'active';

/** O que uma restrição bloqueia de verdade, além do prompt. */
export type MemoryDeny = Pick<PolicyMatch, 'capability' | 'tag' | 'kind' | 'channel'>;

export interface MemoryItem {
  id: string;
  tenantId: string | null;
  kind: MemoryKind;
  scope: MemoryScope;
  /** `all`: o bot de cliente também vê. `internal`: só a equipe. */
  audience: KnowledgeAudience;
  title: string;
  text: string;
  status: MemoryStatus;
  /** Só restrições da empresa: vira regra `deny` nas políticas. */
  deny?: MemoryDeny;
  /** Depois disso a memória deixa de valer (e some das buscas). */
  expiresAt: string | null;
  /** Por que o operador propôs (para quem revisa). */
  reason?: string;
  createdAt: string;
  updatedAt: string;
  createdBy: { type: string; id: string; name?: string } | null;
  /** Quem aprovou ou editou por último no Studio. */
  reviewedBy?: string;
}

export type MemoryItemInput = Omit<MemoryItem, 'id' | 'createdAt' | 'updatedAt'> & { id?: string };

export interface MemoryItemQuery {
  tenantId: string | null;
  kind?: MemoryKind | MemoryKind[];
  status?: MemoryStatus;
  /** Só destes escopos (sem: todos). */
  scopes?: Array<Pick<MemoryScope, 'type' | 'id'>>;
  /** `all`: só o que o bot de cliente pode ver. */
  audience?: KnowledgeAudience;
  /** Inclui as vencidas (para a tela de revisão). */
  includeExpired?: boolean;
  limit?: number;
}

export interface MemoryItemStore {
  /** Mais recentes primeiro. */
  list(query: MemoryItemQuery): Promise<MemoryItem[]>;
  /** Só ativas e dentro da validade, mais relevantes primeiro. */
  search(query: Omit<MemoryItemQuery, 'status' | 'includeExpired'> & { query: string }): Promise<Array<MemoryItem & { score: number }>>;
  get(tenantId: string | null, id: string): Promise<MemoryItem | null>;
  /**
   * Cria (sem `id`) ou substitui. Ao criar, uma memória quase igual do mesmo
   * tipo e escopo é atualizada no lugar de duplicada (menos episódios, que são
   * sempre fatos novos). Episódios guardam só
   * os `MAX_EPISODES_PER_SCOPE` mais recentes.
   */
  save(item: MemoryItemInput): Promise<MemoryItem>;
  remove(tenantId: string | null, id: string): Promise<void>;
}

export const MAX_EPISODES_PER_SCOPE = 100;
/** Propostas esperando revisão por empresa: acima disso o operador avisa em vez de propor. */
export const MAX_PROPOSED_MEMORIES = 30;

const memoryScopeSchema = z.object({
  type: z.string().trim().min(1).max(40),
  id: z.string().trim().max(200),
  label: z.string().trim().max(200).optional(),
});
const oneOrMany = (item: z.ZodString) => z.union([item, z.array(item).min(1).max(30)]);
const memoryDenySchema = z
  .object({
    capability: oneOrMany(z.string().trim().min(1).max(120)).optional(),
    tag: oneOrMany(z.string().trim().min(1).max(80)).optional(),
    kind: z.union([z.enum(['read', 'create', 'update', 'delete', 'action', 'send']), z.array(z.enum(['read', 'create', 'update', 'delete', 'action', 'send'])).min(1)]).optional(),
    channel: oneOrMany(z.string().trim().min(1).max(40)).optional(),
  })
  .refine((d) => d.capability || d.tag || d.kind || d.channel, 'Diga o que a restrição bloqueia (ação, etiqueta, tipo ou canal).');

/** O que as telas mandam para criar ou editar uma memória. */
export const memoryItemInputSchema = z
  .object({
    id: z.string().trim().min(1).max(80).optional(),
    kind: z.enum(MEMORY_KINDS),
    scope: memoryScopeSchema.default(TENANT_SCOPE),
    audience: z.enum(['all', 'internal']).default('internal'),
    title: z.string().trim().min(2).max(120),
    text: z.string().trim().min(3).max(4000),
    status: z.enum(['proposed', 'active']).default('active'),
    deny: memoryDenySchema.optional(),
    expiresAt: z.iso.datetime({ offset: true }).nullable().default(null),
    reason: z.string().trim().max(500).optional(),
  })
  .refine((v) => !v.deny || (v.kind === 'restriction' && v.scope.type === 'tenant'), {
    message: 'Só restrições da empresa toda podem bloquear ações.',
    path: ['deny'],
  });

const active = (item: MemoryItem, now: number) => item.status === 'active' && (!item.expiresAt || Date.parse(item.expiresAt) > now);

/** Parecidas o bastante para serem a mesma memória (palavras em comum sobre o total). */
export function sameMemory(a: Pick<MemoryItem, 'title' | 'text'>, b: Pick<MemoryItem, 'title' | 'text'>) {
  if (normalizeText(a.text).trim() === normalizeText(b.text).trim()) return true;
  const x = new Set(searchTerms(`${a.title} ${a.text}`, 200));
  const y = new Set(searchTerms(`${b.title} ${b.text}`, 200));
  if (x.size < 3 || y.size < 3) return false;
  let common = 0;
  for (const t of x) if (y.has(t)) common++;
  return common / (x.size + y.size - common) >= 0.8;
}

/** Restrições ativas da empresa com `deny`, como regras de política. */
export function restrictionRules(items: MemoryItem[], now = Date.now()): PolicyRuleData[] {
  return items
    .filter((i) => i.kind === 'restriction' && i.deny && i.scope.type === 'tenant' && active(i, now))
    .map((i) => ({ id: `memoria:${i.id}`, description: i.title, match: i.deny!, mode: 'deny' as const, reason: i.text }));
}

/** Memória de processos em memória (testes e protótipos): conta palavras em comum. */
export function createInMemoryMemoryItemStore(): MemoryItemStore {
  let items: MemoryItem[] = [];
  const inScopes = (item: MemoryItem, scopes?: MemoryItemQuery['scopes']) => !scopes || scopes.some((s) => s.type === item.scope.type && s.id === item.scope.id);
  const kinds = (kind?: MemoryKind | MemoryKind[]) => (kind === undefined ? null : new Set(Array.isArray(kind) ? kind : [kind]));
  const filter = (q: MemoryItemQuery) => {
    const now = Date.now();
    const k = kinds(q.kind);
    return items.filter(
      (i) =>
        i.tenantId === q.tenantId &&
        (!k || k.has(i.kind)) &&
        (!q.status || i.status === q.status) &&
        (q.audience !== 'all' || i.audience === 'all') &&
        (q.includeExpired || !i.expiresAt || Date.parse(i.expiresAt) > now) &&
        inScopes(i, q.scopes),
    );
  };
  const newest = (a: MemoryItem, b: MemoryItem) => b.updatedAt.localeCompare(a.updatedAt);
  return {
    async list(q) {
      return filter(q).sort(newest).slice(0, q.limit ?? 200);
    },
    async search(q) {
      const terms = searchTerms(q.query);
      if (!terms.length) return [];
      return filter({ ...q, status: 'active' })
        .map((i) => {
          const text = normalizeText(`${i.title} ${i.text}`);
          return { ...i, score: terms.filter((t) => text.includes(t)).length };
        })
        .filter((i) => i.score > 0)
        .sort((a, b) => b.score - a.score || newest(a, b))
        .slice(0, q.limit ?? 5);
    },
    async get(tenantId, id) {
      return items.find((i) => i.tenantId === tenantId && i.id === id) ?? null;
    },
    async save(input) {
      const now = new Date().toISOString();
      const existing = input.id
        ? items.find((i) => i.tenantId === input.tenantId && i.id === input.id)
        : input.kind !== 'episode' && items.find((i) => i.tenantId === input.tenantId && i.kind === input.kind && i.scope.type === input.scope.type && i.scope.id === input.scope.id && sameMemory(i, input));
      if (existing) {
        // Uma proposta igual a algo já aprovado não rebaixa a memória.
        const merged: MemoryItem = { ...existing, ...input, id: existing.id, createdAt: existing.createdAt, updatedAt: now, status: input.id ? input.status : existing.status === 'active' ? 'active' : input.status };
        items = items.map((i) => (i === existing ? merged : i));
        return merged;
      }
      const item: MemoryItem = { ...input, id: crypto.randomUUID(), createdAt: now, updatedAt: now };
      items.push(item);
      if (item.kind === 'episode') {
        const drop = new Set(
          items
            .filter((i) => i.tenantId === item.tenantId && i.kind === 'episode' && i.scope.type === item.scope.type && i.scope.id === item.scope.id)
            .sort(newest)
            .slice(MAX_EPISODES_PER_SCOPE)
            .map((i) => i.id),
        );
        items = items.filter((i) => !drop.has(i.id));
      }
      return item;
    },
    async remove(tenantId, id) {
      items = items.filter((i) => !(i.tenantId === tenantId && i.id === id));
    },
  };
}
