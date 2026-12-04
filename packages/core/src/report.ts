import type { Artifact, DolfinhosEvent } from './protocol.js';

/**
 * Resultado de uma tarefa da agenda marcada como relatório (`report: true`):
 * o texto final e as tabelas e gráficos que os operadores mostraram.
 */
export interface ScheduledReport {
  id: string;
  tenantId: string | null;
  scheduleId: string;
  title: string;
  at: string;
  /** `awaiting_approval`: parou num pedido que espera alguém na caixa de aprovações. */
  status: 'completed' | 'awaiting_approval' | 'failed';
  text: string;
  artifacts: Artifact[];
  sessionId: string;
  error?: string;
}

export interface ReportStore {
  /** Guarda e apaga os mais antigos da mesma tarefa além do limite da loja. */
  save(report: ScheduledReport): Promise<void>;
  /** Mais recentes primeiro. */
  list(query: { tenantId: string | null; scheduleId?: string; limit?: number }): Promise<ScheduledReport[]>;
}

/** Relatórios guardados por tarefa da agenda (padrão: os 30 últimos). */
export const REPORTS_PER_SCHEDULE = 30;
/** Tabelas e gráficos guardados por relatório. */
export const MAX_REPORT_ARTIFACTS = 10;

export const reportLimit = (limit: number | undefined) => Math.min(Math.max(Math.floor(Number(limit ?? 20)) || 20, 1), 100);

/** Texto final (o que veio depois da última ferramenta) e os artefatos da rodada. */
export function reportFromEvents(events: DolfinhosEvent[]): Pick<ScheduledReport, 'text' | 'artifacts'> {
  const lastTool = events.findLastIndex((e) => e.type === 'tool.result' || e.type === 'tool.calling');
  const chunks = (from: number) =>
    events
      .slice(from)
      .map((e) => (e.type === 'text.delta' ? e.chunk : ''))
      .join('')
      .trim();
  const text = chunks(lastTool + 1) || chunks(0);
  const artifacts = events.flatMap((e) => (e.type === 'tool.result' && e.status === 'success' && e.artifact ? [e.artifact] : [])).slice(-MAX_REPORT_ARTIFACTS);
  return { text: text.slice(0, 20_000), artifacts };
}

export function createInMemoryReportStore(options: { keep?: number } = {}): ReportStore {
  const keep = options.keep ?? REPORTS_PER_SCHEDULE;
  let reports: ScheduledReport[] = [];
  const newest = (a: ScheduledReport, b: ScheduledReport) => (a.at < b.at ? 1 : -1);
  return {
    async save(report) {
      reports.push(structuredClone(report));
      const same = reports.filter((r) => r.tenantId === report.tenantId && r.scheduleId === report.scheduleId).sort(newest);
      const drop = new Set(same.slice(keep).map((r) => r.id));
      reports = reports.filter((r) => !drop.has(r.id));
    },
    async list({ tenantId, scheduleId, limit }) {
      return reports
        .filter((r) => r.tenantId === tenantId && (!scheduleId || r.scheduleId === scheduleId))
        .sort(newest)
        .slice(0, reportLimit(limit))
        .map((r) => structuredClone(r));
    },
  };
}
