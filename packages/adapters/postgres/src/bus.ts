import type { BusMessage, EventBus } from '@dolfinhos/core';

const IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
/** O Postgres recusa avisos acima de 8000 bytes. */
const MAX_PAYLOAD = 7900;

interface ListenClient {
  query(text: string, values?: unknown[]): Promise<unknown>;
  on(event: 'notification', listener: (message: { channel: string; payload?: string }) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  release(error?: Error | boolean): void;
}

export interface PostgresEventBusOptions {
  /** Um `pg.Pool` (precisa de `connect()`: o LISTEN fica numa conexão só dele). */
  client: { query(text: string, values?: unknown[]): Promise<unknown>; connect(): Promise<ListenClient> };
  /** Canal do LISTEN/NOTIFY. Padrão: `dolfinhos_events`. */
  channel?: string;
  onError?: (error: unknown) => void;
}

const isMessage = (m: unknown): m is BusMessage =>
  !!m && typeof m === 'object' && typeof (m as BusMessage).type === 'string' && ((m as BusMessage).tenantId === null || typeof (m as BusMessage).tenantId === 'string');

/**
 * Avisos entre instâncias pelo LISTEN/NOTIFY do Postgres, sem Redis. Cada
 * processo com alguém ouvindo segura uma conexão do pool e reconecta sozinho
 * se ela cair. Avisos perdidos durante a queda não voltam: as telas
 * recarregam ao reconectar.
 */
export function createPostgresEventBus(options: PostgresEventBusOptions): EventBus & { close(): Promise<void> } {
  const channel = options.channel ?? 'dolfinhos_events';
  if (!IDENTIFIER.test(channel)) throw new Error(`Nome de canal inválido: "${channel}".`);
  const listeners = new Set<(message: BusMessage) => void>();
  let connection: Promise<ListenClient> | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  const report = (error: unknown) => options.onError?.(error);

  const dispatch = (payload: string | undefined) => {
    let message: unknown;
    try {
      message = JSON.parse(payload ?? '');
    } catch {
      return;
    }
    if (!isMessage(message)) return;
    for (const listener of [...listeners]) {
      try {
        listener(message);
      } catch (error) {
        report(error);
      }
    }
  };

  function connect() {
    clearTimeout(retry);
    connection = (async () => {
      const client = await options.client.connect();
      let dropped = false;
      const drop = (error: Error) => {
        if (dropped) return;
        dropped = true;
        report(error);
        client.release(error);
        connection = null;
        reconnect();
      };
      client.on('error', drop);
      client.on('notification', (m) => {
        if (m.channel === channel) dispatch(m.payload);
      });
      try {
        await client.query(`listen ${channel}`);
      } catch (error) {
        drop(error as Error);
        throw error;
      }
      attempts = 0;
      return client;
    })();
    connection.catch(() => undefined);
  }

  function reconnect() {
    if (!listeners.size) return;
    const wait = Math.min(1000 * 2 ** attempts++, 30_000);
    retry = setTimeout(connect, wait);
  }

  async function disconnect() {
    clearTimeout(retry);
    const current = connection;
    connection = null;
    if (!current) return;
    try {
      const client = await current;
      await client.query(`unlisten ${channel}`).catch(() => undefined);
      client.release();
    } catch {
      // Já tinha caído.
    }
  }

  return {
    async publish(message) {
      let payload = JSON.stringify(message);
      if (payload.length > MAX_PAYLOAD) payload = JSON.stringify({ type: message.type, tenantId: message.tenantId });
      await options.client.query('select pg_notify($1, $2)', [channel, payload]);
    },
    subscribe(listener) {
      listeners.add(listener);
      if (!connection) connect();
      return () => {
        listeners.delete(listener);
        if (!listeners.size) void disconnect();
      };
    },
    close: disconnect,
  };
}
