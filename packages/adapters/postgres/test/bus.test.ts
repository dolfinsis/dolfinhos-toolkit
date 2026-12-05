import type { BusMessage } from '@dolfinhos/core';
import { EventEmitter } from 'node:events';
import pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPostgresEventBus } from '../src/index.js';

/** Pool falso: guarda as consultas e deixa o teste disparar avisos e quedas. */
function fakePool() {
  const queries: string[] = [];
  const clients: Array<EventEmitter & { released: unknown }> = [];
  const pool = {
    async query(text: string, values?: unknown[]) {
      queries.push(values ? `${text} ${JSON.stringify(values)}` : text);
      return {};
    },
    async connect() {
      const client = Object.assign(new EventEmitter(), {
        released: undefined as unknown,
        query: async (text: string) => void queries.push(text),
        release(error?: unknown) {
          client.released = error ?? true;
        },
      });
      clients.push(client);
      return client;
    },
  };
  return { pool, queries, clients };
}

afterEach(() => vi.useRealTimers());

describe('barramento no Postgres', () => {
  it('ouve o canal, entrega avisos válidos, reconecta depois de cair e solta a conexão sem ouvintes', async () => {
    vi.useFakeTimers();
    const { pool, queries, clients } = fakePool();
    const errors: unknown[] = [];
    const bus = createPostgresEventBus({ client: pool as never, onError: (e) => errors.push(e) });
    const got: BusMessage[] = [];
    const stop = bus.subscribe((m) => got.push(m));
    await vi.advanceTimersByTimeAsync(0);
    expect(queries).toContain('listen dolfinhos_events');

    clients[0]!.emit('notification', { channel: 'dolfinhos_events', payload: JSON.stringify({ type: 'board.changed', tenantId: 't1', data: { task: 'x' } }) });
    clients[0]!.emit('notification', { channel: 'dolfinhos_events', payload: 'lixo' });
    clients[0]!.emit('notification', { channel: 'outro', payload: JSON.stringify({ type: 'x', tenantId: null }) });
    expect(got).toEqual([{ type: 'board.changed', tenantId: 't1', data: { task: 'x' } }]);

    clients[0]!.emit('error', new Error('conexão caiu'));
    expect(clients[0]!.released).toBeInstanceOf(Error);
    await vi.advanceTimersByTimeAsync(1000);
    expect(clients).toHaveLength(2);
    clients[1]!.emit('notification', { channel: 'dolfinhos_events', payload: JSON.stringify({ type: 'approvals.changed', tenantId: null }) });
    expect(got).toHaveLength(2);
    expect(errors).toHaveLength(1);

    stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(queries).toContain('unlisten dolfinhos_events');
    expect(clients[1]!.released).toBe(true);
  });

  it('publica com pg_notify e encurta aviso grande demais', async () => {
    const { pool, queries } = fakePool();
    const bus = createPostgresEventBus({ client: pool as never, channel: 'avisos' });
    await bus.publish({ type: 'board.changed', tenantId: 't1', data: { task: 'a'.repeat(9000) } });
    expect(queries[0]).toBe('select pg_notify($1, $2) ["avisos","{\\"type\\":\\"board.changed\\",\\"tenantId\\":\\"t1\\"}"]');
    expect(() => createPostgresEventBus({ client: pool as never, channel: 'x; drop' })).toThrow();
  });
});

const url = process.env.DOLFINHOS_TEST_DATABASE_URL;
describe.skipIf(!url)('barramento no Postgres (real)', () => {
  it('um aviso publicado por uma instância chega na outra', async () => {
    const a = new pg.Pool({ connectionString: url });
    const b = new pg.Pool({ connectionString: url });
    const channel = `dolfinhos_t_${Date.now()}`;
    const sender = createPostgresEventBus({ client: a, channel });
    const receiver = createPostgresEventBus({ client: b, channel });
    const got = new Promise<BusMessage>((resolve) => receiver.subscribe(resolve));
    await new Promise((r) => setTimeout(r, 200));
    await sender.publish({ type: 'board.changed', tenantId: 't1' });
    expect(await got).toEqual({ type: 'board.changed', tenantId: 't1' });
    await receiver.close();
    await Promise.all([a.end(), b.end()]);
  });
});
