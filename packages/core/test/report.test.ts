import { describe, expect, it } from 'vitest';
import { createInMemoryReportStore, reportFromEvents, type DolfinhosEvent, type ScheduledReport } from '../src/index.js';

const artifact = { kind: 'table' as const, title: 'Vendas', columns: [{ key: 'mes', label: 'Mês' }], rows: [{ mes: 'Nov' }] };

describe('relatórios da agenda', () => {
  it('o texto é a resposta final e os artefatos vêm das consultas que deram certo', () => {
    const events: DolfinhosEvent[] = [
      { type: 'text.delta', agentId: 'chefe', chunk: 'Vou pedir para a Marina.' },
      { type: 'tool.result', agentId: 'w', toolCallId: '1', toolName: 'vendas', status: 'success', output: {}, artifact },
      { type: 'tool.result', agentId: 'w', toolCallId: '2', toolName: 'vendas', status: 'error', output: {}, artifact },
      { type: 'text.delta', agentId: 'chefe', chunk: 'Vendas de novembro: ' },
      { type: 'text.delta', agentId: 'chefe', chunk: 'R$ 27 mil.' },
    ];
    expect(reportFromEvents(events)).toEqual({ text: 'Vendas de novembro: R$ 27 mil.', artifacts: [artifact] });
    expect(reportFromEvents(events.slice(0, 2)).text).toBe('Vou pedir para a Marina.');
  });

  it('guarda os últimos de cada tarefa, por empresa', async () => {
    const store = createInMemoryReportStore({ keep: 2 });
    const r = (id: string, at: string, over: Partial<ScheduledReport> = {}): ScheduledReport => ({ id, tenantId: 't1', scheduleId: 'semanal', title: 'Semanal', at, status: 'completed', text: id, artifacts: [], sessionId: 's', ...over });
    await store.save(r('a', '2026-12-01T10:00:00.000Z'));
    await store.save(r('b', '2026-12-02T10:00:00.000Z'));
    await store.save(r('c', '2026-12-03T10:00:00.000Z'));
    await store.save(r('d', '2026-12-03T11:00:00.000Z', { scheduleId: 'diario' }));
    await store.save(r('e', '2026-12-03T12:00:00.000Z', { tenantId: 't2' }));
    expect((await store.list({ tenantId: 't1' })).map((x) => x.id)).toEqual(['d', 'c', 'b']);
    expect((await store.list({ tenantId: 't1', scheduleId: 'semanal', limit: 1 })).map((x) => x.id)).toEqual(['c']);
  });
});
