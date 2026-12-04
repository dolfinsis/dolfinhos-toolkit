/**
 * Fila durável: execuções de bots, automações e agenda saem do pedido HTTP,
 * com repetição em caso de falha e chave de idempotência (o mesmo webhook
 * entregue duas vezes vira um trabalho só). Entrega pelo menos uma vez.
 */
export type JobStatus = 'queued' | 'running' | 'done' | 'failed';

export interface Job {
  id: string;
  /** `chat`, `event`, `schedule`... */
  type: string;
  tenantId: string | null;
  payload: Record<string, unknown>;
  /** Chave de idempotência: enfileirar de novo com a mesma chave não cria outro trabalho. */
  key: string | null;
  status: JobStatus;
  runAt: string;
  attempts: number;
  maxAttempts: number;
  lastError?: string;
  lockedBy?: string | null;
  lockedUntil?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EnqueueInput {
  type: string;
  tenantId: string | null;
  payload: Record<string, unknown>;
  key?: string;
  /** Padrão: agora. */
  runAt?: Date;
  /** Padrão: 5. */
  maxAttempts?: number;
}

export interface JobQueue {
  /** `created: false` quando a chave já existia (devolve o trabalho que já estava lá). */
  enqueue(input: EnqueueInput): Promise<{ job: Job; created: boolean }>;
  /**
   * Pega trabalhos vencidos para este processo e os marca como em andamento
   * por `leaseMs`. Trabalho de um processo que morreu volta depois do prazo.
   */
  claim(args: { worker: string; limit?: number; leaseMs?: number }): Promise<Job[]>;
  complete(id: string): Promise<void>;
  /** Com `retryAt`, volta para a fila nesse horário; sem, fica como falha. */
  fail(id: string, error: string, retryAt: Date | null): Promise<void>;
  list(query: { tenantId?: string | null; status?: JobStatus; type?: string; limit?: number }): Promise<Job[]>;
  /** Apaga concluídos e falhos anteriores a `before` (as chaves voltam a valer). */
  prune(before: Date): Promise<number>;
}

export const DEFAULT_LEASE_MS = 5 * 60_000;

/** Espera antes da tentativa seguinte: 30 s, 1 min, 2 min... até 1 h. */
export const retryDelay = (attempt: number) => Math.min(30_000 * 2 ** Math.max(attempt - 1, 0), 60 * 60_000);

/** Fila em memória (testes, protótipos e um processo só: não sobrevive a reinício). */
export function createInMemoryJobQueue(): JobQueue {
  let jobs: Job[] = [];
  const now = () => new Date().toISOString();
  const update = (id: string, change: Partial<Job>) => {
    jobs = jobs.map((j) => (j.id === id ? { ...j, ...change, updatedAt: now() } : j));
  };
  return {
    async enqueue(input) {
      if (input.key) {
        const existing = jobs.find((j) => j.key === input.key);
        if (existing) return { job: existing, created: false };
      }
      const at = now();
      const job: Job = {
        id: crypto.randomUUID(),
        type: input.type,
        tenantId: input.tenantId,
        payload: structuredClone(input.payload),
        key: input.key ?? null,
        status: 'queued',
        runAt: (input.runAt ?? new Date()).toISOString(),
        attempts: 0,
        maxAttempts: input.maxAttempts ?? 5,
        createdAt: at,
        updatedAt: at,
      };
      jobs.push(job);
      return { job, created: true };
    },
    async claim({ worker, limit = 10, leaseMs = DEFAULT_LEASE_MS }) {
      const t = Date.now();
      // Trabalho que derrubou o processo em todas as tentativas não volta mais.
      for (const j of jobs) if (j.status === 'running' && Date.parse(j.lockedUntil ?? '') <= t && j.attempts >= j.maxAttempts) update(j.id, { status: 'failed', lastError: 'O processo parou durante a execução em todas as tentativas.', lockedBy: null, lockedUntil: null });
      const due = jobs
        .filter((j) => (j.status === 'queued' && Date.parse(j.runAt) <= t) || (j.status === 'running' && Date.parse(j.lockedUntil ?? '') <= t))
        .sort((a, b) => a.runAt.localeCompare(b.runAt))
        .slice(0, limit);
      const until = new Date(t + leaseMs).toISOString();
      for (const j of due) update(j.id, { status: 'running', attempts: j.attempts + 1, lockedBy: worker, lockedUntil: until });
      return due.map((j) => jobs.find((x) => x.id === j.id)!);
    },
    async complete(id) {
      update(id, { status: 'done', lockedBy: null, lockedUntil: null });
    },
    async fail(id, error, retryAt) {
      update(id, retryAt ? { status: 'queued', runAt: retryAt.toISOString(), lastError: error, lockedBy: null, lockedUntil: null } : { status: 'failed', lastError: error, lockedBy: null, lockedUntil: null });
    },
    async list({ tenantId, status, type, limit = 100 }) {
      return jobs
        .filter((j) => (tenantId === undefined || j.tenantId === tenantId) && (!status || j.status === status) && (!type || j.type === type))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, limit);
    },
    async prune(before) {
      const size = jobs.length;
      jobs = jobs.filter((j) => !((j.status === 'done' || j.status === 'failed') && Date.parse(j.updatedAt) < before.getTime()));
      return size - jobs.length;
    },
  };
}
