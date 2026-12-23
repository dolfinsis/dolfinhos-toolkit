import { ArtifactView } from '@dolfinhos/react';
import { useId, useState } from 'react';
import { useLive, useResource, useStudio, type ScheduledReport, type Text } from './api.js';
import { Badge, Empty, Field, formatDateTime, Loading, Notice, Section } from './ui.js';

const STATUS: Record<ScheduledReport['status'], { label: Text; tone: 'success' | 'warning' | 'danger' } | null> = {
  completed: null,
  awaiting_approval: { label: ['Stopped at an approval', 'Parou numa aprovação'], tone: 'warning' },
  failed: { label: ['Failed', 'Falhou'], tone: 'danger' },
};

/** Relatórios que as tarefas da agenda marcadas como relatório deixaram, mais recentes primeiro. */
export function ReportsList() {
  const { client, locale, tr } = useStudio();
  const ids = useId();
  const [schedule, setSchedule] = useState('');
  const settings = useResource(() => client.settings(), [client]);
  const reports = useResource(() => client.reports({ ...(schedule ? { schedule } : {}), limit: 30 }), [client, schedule]);
  useLive('reports.changed', reports.reload);
  const sources = (settings.data?.schedules ?? []).filter((s) => s.report);
  const list = reports.data ?? [];

  return (
    <Section
      title={tr('Reports', 'Relatórios')}
      description={tr('What the scheduled tasks marked as reports delivered, with the tables and charts the operators built. The last 30 of each task are kept.', 'O que as tarefas da agenda marcadas como relatório entregaram, com as tabelas e gráficos que os operadores montaram. Ficam os 30 últimos de cada tarefa.')}
      actions={
        sources.length > 1 && (
          <Field label={tr('Task', 'Tarefa')} htmlFor={`${ids}-tarefa`}>
            <select id={`${ids}-tarefa`} className="dlf-select" value={schedule} onChange={(e) => setSchedule(e.target.value)}>
              <option value="">{tr('All', 'Todas')}</option>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.description ?? s.instruction.slice(0, 60)}
                </option>
              ))}
            </select>
          </Field>
        )
      }
    >
      {reports.error && <Notice tone="error">{reports.error}</Notice>}
      {reports.loading && !reports.data && <Loading />}
      {reports.data && !list.length && (
        <Empty title={tr('No reports yet', 'Nenhum relatório ainda')}>{tr('In the Automations tab, create a scheduled task and check “Keep the result as a report”. E.g. every Monday at 8:00, summarize the week\'s sales.', 'Na aba Automações, crie uma tarefa agendada e marque “Guardar o resultado como relatório”. Ex.: toda segunda às 8h, resumir as vendas da semana.')}</Empty>
      )}
      {!!list.length && (
        <ul className="dlf-list">
          {list.map((r, i) => (
            <li key={r.id} className="dlf-item">
              <details className="dlf-details dlf-report" open={i === 0}>
                <summary>
                  <span className="dlf-item-title" style={{ display: 'inline' }}>
                    {r.title}
                  </span>{' '}
                  <span className="dlf-muted">
                    · <time dateTime={r.at}>{formatDateTime(r.at, locale)}</time>
                  </span>{' '}
                  {STATUS[r.status] && <Badge tone={STATUS[r.status]!.tone}>{tr(...STATUS[r.status]!.label)}</Badge>}
                </summary>
                <div className="dlf-stack" style={{ marginTop: 12 }}>
                  {r.error && <Notice tone="error">{r.error}</Notice>}
                  {r.status === 'awaiting_approval' && <p className="dlf-muted">{tr('An action in this report is waiting for someone in the Approvals tab.', 'Uma ação deste relatório espera alguém na aba Aprovações.')}</p>}
                  {r.text ? <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{r.text}</p> : <p className="dlf-muted">{tr('No text in this run.', 'Sem texto nesta rodada.')}</p>}
                  {r.artifacts.map((a, n) => (
                    <ArtifactView key={n} artifact={a} locale={locale} />
                  ))}
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
