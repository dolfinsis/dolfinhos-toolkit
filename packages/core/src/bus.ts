/**
 * Avisos curtos entre instâncias ("algo mudou"), para as telas recarregarem
 * sozinhas: aprovações, quadro de tarefas, execuções terminadas. Levam só
 * ids e situação, nunca conteúdo: quem recebe busca o resto pela rota de
 * sempre, com as permissões de sempre.
 */
export interface BusMessage {
  /** `approvals.changed`, `board.changed`, `run.finished`... */
  type: string;
  tenantId: string | null;
  /** Ids e situação (pequeno: o Postgres limita o aviso a 8 KB). */
  data?: Record<string, string | number | boolean | null>;
}

export interface EventBus {
  publish(message: BusMessage): Promise<void>;
  /** Recebe os avisos de todas as instâncias. Devolve a função que cancela. */
  subscribe(listener: (message: BusMessage) => void): () => void;
}

/** Barramento de um processo só (padrão sem banco; não chega a outras instâncias). */
export function createInMemoryEventBus(): EventBus {
  const listeners = new Set<(message: BusMessage) => void>();
  return {
    async publish(message) {
      for (const listener of [...listeners]) {
        try {
          listener(message);
        } catch {
          // Um ouvinte quebrado não derruba os outros.
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
