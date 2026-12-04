import { describe, expect, it } from 'vitest';
import { createInMemoryJobQueue, nextCronRun, parseCron, retryDelay } from '../src/index.js';

describe('agenda', () => {
  it('dias úteis às 8h no horário de Brasília', () => {
    // Sábado 05/12/2026 09:00 em Brasília (12:00 UTC): a próxima é segunda 07/12 às 8h (11:00 UTC).
    expect(nextCronRun('0 8 * * 1-5', new Date('2026-12-05T12:00:00Z')).toISOString()).toBe('2026-12-07T11:00:00.000Z');
    // Antes das 8h do mesmo dia: hoje mesmo.
    expect(nextCronRun('0 8 * * 1-5', new Date('2026-12-04T10:00:00Z')).toISOString()).toBe('2026-12-04T11:00:00.000Z');
    // Nunca devolve o próprio instante.
    expect(nextCronRun('0 8 * * 1-5', new Date('2026-12-04T11:00:00Z')).toISOString()).toBe('2026-12-07T11:00:00.000Z');
  });

  it('passos, listas, fuso e horário de verão', () => {
    expect(nextCronRun('*/15 * * * *', new Date('2026-12-04T10:07:30Z')).toISOString()).toBe('2026-12-04T10:15:00.000Z');
    expect(nextCronRun('30 9 1,15 * *', new Date('2026-12-02T00:00:00Z')).toISOString()).toBe('2026-12-15T12:30:00.000Z');
    expect(nextCronRun('0 9 * * *', new Date('2026-12-04T00:00:00Z'), 'UTC').toISOString()).toBe('2026-12-04T09:00:00.000Z');
    // Nova York: 9h é 14:00 UTC no inverno e 13:00 UTC depois do horário de verão (08/03/2026).
    expect(nextCronRun('0 9 * * *', new Date('2026-03-07T15:00:00Z'), 'America/New_York').toISOString()).toBe('2026-03-08T13:00:00.000Z');
    // Dia do mês OU dia da semana, como no cron: dia 1 ou domingo.
    expect(nextCronRun('0 0 1 * 0', new Date('2026-12-02T12:00:00Z'), 'UTC').toISOString()).toBe('2026-12-06T00:00:00.000Z');
  });

  it('recusa agenda inválida e data que nunca acontece', () => {
    expect(() => parseCron('0 8 * *')).toThrow(/5 campos/);
    expect(() => parseCron('61 * * * *')).toThrow(/minuto/);
    expect(() => parseCron('0 8 * * seg')).toThrow(/dia da semana/);
    expect(() => nextCronRun('0 0 31 2 *', new Date())).toThrow(/nunca/);
    expect(() => nextCronRun('0 0 * * *', new Date(), 'Marte/Base')).toThrow(/Fuso/);
  });
});

describe('fila em memória', () => {
  it('idempotência, prazo de trabalho, repetição e falha definitiva', async () => {
    const queue = createInMemoryJobQueue();
    const first = await queue.enqueue({ type: 'chat', tenantId: 't1', payload: { a: 1 }, key: 'whatsapp:m1', maxAttempts: 2 });
    const again = await queue.enqueue({ type: 'chat', tenantId: 't1', payload: { a: 2 }, key: 'whatsapp:m1' });
    expect(again).toMatchObject({ created: false, job: { id: first.job.id, payload: { a: 1 } } });
    await queue.enqueue({ type: 'chat', tenantId: 't1', payload: {}, runAt: new Date(Date.now() + 60_000) });

    const [job] = await queue.claim({ worker: 'w1' });
    expect(job).toMatchObject({ id: first.job.id, status: 'running', attempts: 1, lockedBy: 'w1' });
    expect(await queue.claim({ worker: 'w2' })).toEqual([]); // o outro ainda não venceu e este está preso por w1

    await queue.fail(job!.id, 'caiu', new Date(Date.now() - 1));
    const [retry] = await queue.claim({ worker: 'w2', leaseMs: -1 });
    expect(retry).toMatchObject({ attempts: 2, lastError: 'caiu' });
    // Prazo vencido e tentativas esgotadas: falha em vez de voltar.
    expect(await queue.claim({ worker: 'w3' })).toEqual([]);
    expect((await queue.list({ status: 'failed' }))[0]).toMatchObject({ id: job!.id });
    expect(retryDelay(1)).toBe(30_000);
    expect(retryDelay(20)).toBe(3_600_000);
    expect(await queue.prune(new Date(Date.now() + 1000))).toBe(1);
  });
});
