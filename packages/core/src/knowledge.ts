import type { Actor } from './policy.js';

/**
 * Quem pode ler um documento: `all` também o bot de cliente; `internal` só
 * o assistente da equipe (ex.: margem mínima, roteiro de objeções).
 */
export type KnowledgeAudience = 'all' | 'internal';

export interface KnowledgeDoc {
  id: string;
  tenantId: string | null;
  title: string;
  content: string;
  audience: KnowledgeAudience;
  tags: string[];
  updatedAt: string;
  updatedBy?: string;
}

export interface KnowledgeHit {
  docId: string;
  title: string;
  /** O trecho mais relevante do documento. */
  excerpt: string;
  score: number;
}

export interface KnowledgeSearch {
  tenantId: string | null;
  query: string;
  /** `all`: só documentos para clientes. `internal`: todos. */
  audience: KnowledgeAudience;
  limit?: number;
}

export interface KnowledgeStore {
  list(tenantId: string | null): Promise<KnowledgeDoc[]>;
  get(tenantId: string | null, id: string): Promise<KnowledgeDoc | null>;
  /** Cria ou substitui (pelo `id`). */
  save(doc: Omit<KnowledgeDoc, 'updatedAt'>): Promise<KnowledgeDoc>;
  remove(tenantId: string | null, id: string): Promise<void>;
  search(query: KnowledgeSearch): Promise<KnowledgeHit[]>;
}

/** Sem acento e em minúsculas: "Política" e "politica" são a mesma palavra na busca. */
export const normalizeText = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

const STOPWORDS = new Set(
  'a o as os um uma uns umas de do da dos das em no na nos nas por pelo pela para pra com sem sob que qual quais quando como onde e ou mas se nao sim ja eu voce voces ele ela eles elas nos me te lhe meu minha seu sua isso isto esse essa este esta aquele aquela tem ter ser estar sao foi vai vou ha muito mais menos tambem so ao aos ate entao porque oi ola bom boa dia tarde noite tudo bem obrigado obrigada favor gostaria queria quero saber'.split(' '),
);

/** Palavras que valem na busca: sem acento, sem palavras vazias, só letras e números (seguro para `to_tsquery`). */
export function searchTerms(query: string, max = 12): string[] {
  const words = normalizeText(query).match(/[a-z0-9]+/g) ?? [];
  return [...new Set(words.filter((w) => w.length >= 3 && !STOPWORDS.has(w)))].slice(0, max);
}

/** Corta o texto em trechos de ~`size` caracteres, nas quebras de parágrafo quando dá. */
export function chunkText(content: string, size = 1200): string[] {
  const paragraphs = content.replace(/\r\n/g, '\n').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const chunks: string[] = [];
  let current = '';
  for (const paragraph of paragraphs) {
    if (current && current.length + paragraph.length + 2 > size) {
      chunks.push(current);
      current = '';
    }
    if (paragraph.length > size) {
      for (let i = 0; i < paragraph.length; i += size) chunks.push(paragraph.slice(i, i + size));
      continue;
    }
    current = current ? `${current}\n\n${paragraph}` : paragraph;
  }
  if (current) chunks.push(current);
  return chunks.length ? chunks : [content.slice(0, size)];
}

/** Base de conhecimento em memória (testes e protótipos): conta palavras em comum por trecho. */
export function createInMemoryKnowledgeStore(): KnowledgeStore {
  const docs = new Map<string, KnowledgeDoc>();
  const key = (tenantId: string | null, id: string) => `${tenantId ?? ''}\u0000${id}`;
  return {
    async list(tenantId) {
      return [...docs.values()].filter((d) => d.tenantId === tenantId).sort((a, b) => a.title.localeCompare(b.title));
    },
    async get(tenantId, id) {
      return docs.get(key(tenantId, id)) ?? null;
    },
    async save(doc) {
      const saved = { ...doc, tags: [...doc.tags], updatedAt: new Date().toISOString() };
      docs.set(key(doc.tenantId, doc.id), saved);
      return saved;
    },
    async remove(tenantId, id) {
      docs.delete(key(tenantId, id));
    },
    async search({ tenantId, query, audience, limit = 4 }) {
      const terms = searchTerms(query);
      if (!terms.length) return [];
      const hits: KnowledgeHit[] = [];
      for (const doc of docs.values()) {
        if (doc.tenantId !== tenantId || (audience === 'all' && doc.audience !== 'all')) continue;
        let best: KnowledgeHit | null = null;
        for (const excerpt of chunkText(doc.content)) {
          const text = normalizeText(`${doc.title} ${excerpt}`);
          const score = terms.filter((t) => text.includes(t)).length;
          if (score && (!best || score > best.score)) best = { docId: doc.id, title: doc.title, excerpt, score };
        }
        if (best) hits.push(best);
      }
      return hits.sort((a, b) => b.score - a.score).slice(0, limit);
    },
  };
}

/** Um fato guardado sobre alguém: um contato, uma pessoa da equipe... */
export interface FactSubject {
  /** Ex.: `contact`, `user`. */
  type: string;
  id: string;
  /** Nome para mostrar nas telas (ex.: o nome do contato quando o fato foi guardado). */
  label?: string;
}

export interface Fact {
  id: string;
  tenantId: string | null;
  subject: FactSubject;
  text: string;
  createdAt: string;
  /** Quem guardou (o bot, uma pessoa pelo assistente...). */
  createdBy: Actor | null;
}

export interface FactStore {
  /** Mais recentes primeiro. */
  list(query: { tenantId: string | null; subject: Pick<FactSubject, 'type' | 'id'>; limit?: number }): Promise<Fact[]>;
  /** De quem há fatos guardados, com a quantidade (para as telas). */
  subjects(query: { tenantId: string | null; type?: string; limit?: number }): Promise<Array<FactSubject & { count: number; lastAt: string }>>;
  get(tenantId: string | null, id: string): Promise<Fact | null>;
  /** Guarda e mantém só os `MAX_FACTS_PER_SUBJECT` mais recentes de cada um. */
  add(fact: Omit<Fact, 'id' | 'createdAt'>): Promise<Fact>;
  remove(tenantId: string | null, id: string): Promise<void>;
}

export const MAX_FACTS_PER_SUBJECT = 50;

/** Memória de fatos em memória (testes e protótipos). */
export function createInMemoryFactStore(): FactStore {
  let facts: Fact[] = [];
  const same = (f: Fact, tenantId: string | null, s: Pick<FactSubject, 'type' | 'id'>) => f.tenantId === tenantId && f.subject.type === s.type && f.subject.id === s.id;
  return {
    async list({ tenantId, subject, limit = MAX_FACTS_PER_SUBJECT }) {
      return facts.filter((f) => same(f, tenantId, subject)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
    },
    async subjects({ tenantId, type, limit = 200 }) {
      const groups = new Map<string, FactSubject & { count: number; lastAt: string }>();
      for (const f of [...facts].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
        if (f.tenantId !== tenantId || (type && f.subject.type !== type)) continue;
        const k = `${f.subject.type}:${f.subject.id}`;
        const g = groups.get(k);
        if (g) g.count += 1;
        else groups.set(k, { ...f.subject, count: 1, lastAt: f.createdAt });
      }
      return [...groups.values()].slice(0, limit);
    },
    async get(tenantId, id) {
      return facts.find((f) => f.tenantId === tenantId && f.id === id) ?? null;
    },
    async add(input) {
      const fact: Fact = { ...input, id: crypto.randomUUID(), createdAt: new Date().toISOString() };
      facts.push(fact);
      const mine = facts.filter((f) => same(f, input.tenantId, input.subject)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const drop = new Set(mine.slice(MAX_FACTS_PER_SUBJECT).map((f) => f.id));
      facts = facts.filter((f) => !drop.has(f.id));
      return fact;
    },
    async remove(tenantId, id) {
      facts = facts.filter((f) => !(f.tenantId === tenantId && f.id === id));
    },
  };
}
