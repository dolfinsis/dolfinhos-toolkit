import { z } from 'zod';
import type { CapabilitySelector } from './pod.js';

/**
 * Operadores: agentes com nome, rosto e função, guardados por empresa. A
 * empresa começa com um (o chefe, que é o orquestrador). Ele propõe outros, e
 * quem administra cria, edita, pausa e ativa no Studio.
 *
 * Um operador age sempre como quem pediu: cada ação dele passa pela mesma
 * política, então ele nunca faz mais do que a pessoa (ou o bot) poderia.
 */

export const AVATAR_SHAPES = ['square', 'tab', 'circle', 'capsule', 'egg', 'pebble', 'hexagon', 'drop'] as const;
/** Cores sugeridas: todas contrastam com fundo branco (as mesmas do `@dolfinhos/avatar`). */
export const AVATAR_COLORS = [
  '#2563eb', '#0284c7', '#0f766e', '#15803d', '#4d7c0f', '#a16207', '#c2410c', '#dc2626',
  '#e11d48', '#be123c', '#db2777', '#c026d3', '#9333ea', '#7c3aed', '#4f46e5', '#475569',
] as const;

/** Rosto do operador: forma em contorno com dois olhos (sem boca), numa cor. */
export interface AvatarSpec {
  shape: (typeof AVATAR_SHAPES)[number];
  /** Cor do rosto, `#rrggbb`. */
  color: string;
}

export type OperatorStatus = 'active' | 'paused' | 'proposed' | 'archived';

export interface Operator {
  id: string;
  tenantId: string | null;
  name: string;
  /** Função curta ("Atendimento N1"). */
  role: string;
  /** Quando acionar este operador (o chefe lê isso para escolher). */
  description?: string;
  /** Tom e jeito de trabalhar. */
  persona?: string;
  avatar: AvatarSpec;
  /**
   * Ações que pode usar, por característica. Prefira etiquetas e entidades a
   * nomes: uma rota nova com a mesma etiqueta entra sozinha.
   */
  capabilities: CapabilitySelector[];
  /** O que nunca fazer. */
  restrictions: string[];
  /** Freios de uso. Sem eles, valem só os limites da empresa. */
  limits?: OperatorLimits;
  status: OperatorStatus;
  createdBy: { type: 'user' | 'operator' | 'system'; id: string };
  /** Por que foi proposto (quando um operador propõe outro). */
  reason?: string;
  updatedBy?: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface OperatorLimits {
  /** Ações (tudo que não é consulta) que pode executar cada vez que é acionado. */
  actionsPerRun?: number;
  /** Chamadas ao modelo por minuto (somando todas as execuções). */
  callsPerMinute?: number;
  /** Custo nas últimas 24 horas, na moeda de `pricing`. */
  dailyCost?: number;
}

export type OperatorInput = Omit<Operator, 'version' | 'createdAt' | 'updatedAt'>;

export interface OperatorStore {
  list(tenantId: string | null): Promise<Operator[]>;
  get(tenantId: string | null, id: string): Promise<Operator | null>;
  /**
   * Cria ou atualiza. Com `expectedVersion`, lança `OperatorConflictError` se
   * outra edição gravou antes; sem ele, só cria (e falha se o id já existe).
   */
  save(operator: OperatorInput, expectedVersion?: number): Promise<Operator>;
}

export class OperatorConflictError extends Error {
  constructor(id: string) {
    super(`O operador "${id}" foi alterado por outra pessoa ou já existe. Recarregue e tente de novo.`);
    this.name = 'OperatorConflictError';
  }
}

/** Id do operador-chefe, que é o orquestrador de cada empresa. */
export const CHIEF_OPERATOR_ID = 'chefe';
/** Propostas esperando alguém decidir, por empresa. Acima disso o chefe não propõe mais. */
export const MAX_PROPOSED_OPERATORS = 10;

const OPERATOR_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;

const text = (max: number) => z.string().trim().min(1).max(max);
const list = z.array(z.string().trim().min(1).max(80)).max(30);

/**
 * Contraste da cor com fundo branco no ponto mais claro do degradê do rosto
 * (a cor misturada 16% com branco), para o rosto aparecer em qualquer tela.
 */
export function avatarContrast(color: string) {
  const channel = (i: number) => {
    const mixed = (parseInt(color.slice(i, i + 2), 16) * 0.84 + 255 * 0.16) / 255;
    return mixed <= 0.03928 ? mixed / 12.92 : ((mixed + 0.055) / 1.055) ** 2.4;
  };
  return 1.05 / (0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5) + 0.05);
}

export const avatarSchema = z.object({
  shape: z.enum(AVATAR_SHAPES),
  color: z
    .string()
    .regex(COLOR, 'Use uma cor no formato #rrggbb.')
    .refine((c) => avatarContrast(c) >= 3, 'Cor clara demais: o rosto some no fundo branco. Escolha uma cor mais escura.'),
});

export const selectorSchema = z
  .object({
    names: list.optional(),
    kinds: z.array(z.enum(['read', 'create', 'update', 'delete', 'action', 'send'])).max(6).optional(),
    tags: list.optional(),
    entities: list.optional(),
    exclude: list.optional(),
  })
  .refine((s) => s.names?.length || s.tags?.length || s.entities?.length || s.kinds?.length, 'Um seletor vazio daria todas as ações: informe nomes, etiquetas, entidades ou tipos.');

/** O que o Studio (ou a API) envia para criar ou editar um operador. */
export const operatorInputSchema = z.object({
  id: z.string().regex(OPERATOR_ID, 'Id: letras minúsculas, números e "-".').optional(),
  name: text(40),
  role: text(60),
  description: z.string().trim().max(300).optional(),
  persona: z.string().trim().max(2000).optional(),
  avatar: avatarSchema.optional(),
  capabilities: z.array(selectorSchema).max(10).default([]),
  restrictions: z.array(text(300)).max(20).default([]),
  limits: z
    .object({
      actionsPerRun: z.number().int().min(1).max(500).optional(),
      callsPerMinute: z.number().int().min(1).max(1000).optional(),
      dailyCost: z.number().positive().max(1e7).optional(),
    })
    .optional(),
  status: z.enum(['active', 'paused', 'proposed', 'archived']).optional(),
  version: z.number().int().min(1).optional(),
});

/** Hash pequeno e estável (FNV-1a), para o mesmo nome dar sempre o mesmo rosto. */
function hash(value: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Um rosto a partir de um texto (nome ou id). */
export function avatarFromSeed(seed: string): AvatarSpec {
  const h = hash(seed);
  return {
    shape: AVATAR_SHAPES[h % AVATAR_SHAPES.length]!,
    color: AVATAR_COLORS[(h >>> 16) % AVATAR_COLORS.length]!,
  };
}

/** Id legível a partir do nome ("Marina Atendimento" → "marina-atendimento"). */
export function operatorIdFrom(name: string) {
  const base = name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return base || 'operador';
}

export function defaultChief(tenantId: string | null): OperatorInput {
  return {
    id: CHIEF_OPERATOR_ID,
    tenantId,
    name: 'Dolfinho',
    role: 'Operador-chefe',
    description: 'Conversa, consulta, planeja e aciona os outros operadores.',
    avatar: { shape: 'square', color: '#2563eb' },
    capabilities: [],
    restrictions: [],
    status: 'active',
    createdBy: { type: 'system', id: 'dolfinhos' },
  };
}

/** O chefe da empresa; cria o padrão na primeira vez. */
export async function ensureChief(store: OperatorStore, tenantId: string | null): Promise<Operator> {
  const found = await store.get(tenantId, CHIEF_OPERATOR_ID);
  if (found) return found;
  try {
    return await store.save(defaultChief(tenantId));
  } catch (error) {
    // Duas requisições criaram ao mesmo tempo: vale o que gravou primeiro.
    if (error instanceof OperatorConflictError) return (await store.get(tenantId, CHIEF_OPERATOR_ID))!;
    throw error;
  }
}

/** Texto de prompt com persona e restrições de um operador. */
export function operatorInstructions(operator: Pick<Operator, 'persona' | 'restrictions'>) {
  return [
    operator.persona ? `Jeito de trabalhar: ${operator.persona}` : '',
    operator.restrictions.length ? `Nunca faça:\n${operator.restrictions.map((r) => `- ${r}`).join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function createInMemoryOperatorStore(): OperatorStore {
  const rows = new Map<string, Operator>();
  const key = (tenantId: string | null, id: string) => `${tenantId ?? ''}\u0000${id}`;
  const copy = (op: Operator): Operator => structuredClone(op);
  return {
    async list(tenantId) {
      return [...rows.values()].filter((op) => op.tenantId === tenantId).map(copy);
    },
    async get(tenantId, id) {
      const op = rows.get(key(tenantId, id));
      return op ? copy(op) : null;
    },
    async save(input, expectedVersion) {
      const k = key(input.tenantId, input.id);
      const current = rows.get(k);
      if (expectedVersion === undefined ? current : current?.version !== expectedVersion) throw new OperatorConflictError(input.id);
      const now = new Date().toISOString();
      const saved: Operator = { ...structuredClone(input), version: (current?.version ?? 0) + 1, createdAt: current?.createdAt ?? now, updatedAt: now };
      rows.set(k, saved);
      return copy(saved);
    },
  };
}
