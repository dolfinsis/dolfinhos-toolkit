import { useId, useState } from 'react';
import { useResource, useStudio, type UsageTotals } from './api.js';
import { Empty, Field, formatMoney, formatNumber, Loading, Notice, Section } from './ui.js';

type Period = 'month' | 'last-month' | '7d';

const DEFAULT_CHANNELS: Record<string, string> = {
  app: 'Painel',
  bot: 'Bot',
  task: 'Automação',
  api: 'API',
  mcp: 'MCP',
};

const periodRange = (period: Period) => {
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  if (period === 'month') return { from: monthStart.toISOString(), to: new Date(now.getTime() + 60_000).toISOString() };
  if (period === 'last-month') return { from: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString(), to: monthStart.toISOString() };
  return { from: new Date(now.getTime() - 7 * 86_400_000).toISOString(), to: new Date(now.getTime() + 60_000).toISOString() };
};

/** Uso e custo de IA: total, limite do mês, por dia, por canal e por modelo. */
export function UsageReport() {
  const { client, labels, locale } = useStudio();
  const ids = useId();
  const [period, setPeriod] = useState<Period>('month');
  const usage = useResource(() => client.usage(periodRange(period)), [client, period]);
  const data = usage.data;
  const money = (n: number) => formatMoney(n, data?.currency ?? null, locale);
  const tokens = (t: UsageTotals) => formatNumber(t.inputTokens + t.outputTokens, locale);
  const channelLabel = (c: string) => labels.channels?.[c] ?? DEFAULT_CHANNELS[c] ?? c;
  const maxDay = Math.max(...(data?.byDay.map((d) => (data.currency ? d.cost : d.inputTokens + d.outputTokens)) ?? [0]), 0);
  const used = data?.budget && period === 'month' ? data.total.cost / data.budget.monthly : null;

  return (
    <Section
      title="Uso e custos"
      description="Quanto o assistente, o bot e as automações gastaram com IA."
      actions={
        <Field label="Período" htmlFor={`${ids}-periodo`}>
          <select id={`${ids}-periodo`} className="dlf-select" value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
            <option value="month">Este mês</option>
            <option value="last-month">Mês passado</option>
            <option value="7d">Últimos 7 dias</option>
          </select>
        </Field>
      }
    >
      {usage.error && <Notice tone="error">{usage.error}</Notice>}
      {usage.loading && !data && <Loading />}
      {data && (
        <>
          <dl className="dlf-stats">
            <div className="dlf-stat">
              <dt>Custo</dt>
              <dd>{data.currency ? money(data.total.cost) : '—'}</dd>
            </div>
            <div className="dlf-stat">
              <dt>Conversas e tarefas</dt>
              <dd>{formatNumber(data.total.runs, locale)}</dd>
            </div>
            <div className="dlf-stat">
              <dt>Tokens</dt>
              <dd>{tokens(data.total)}</dd>
            </div>
          </dl>
          {!data.currency && <p className="dlf-muted">Sem tabela de preços configurada na aplicação: só os tokens aparecem.</p>}
          {data.total.unpricedCalls > 0 && data.currency && (
            <p className="dlf-muted">{formatNumber(data.total.unpricedCalls, locale)} chamadas usaram modelos sem preço configurado e não entram no custo.</p>
          )}
          {used !== null && data.budget && (
            <div className="dlf-field">
              <p className="dlf-muted" id={`${ids}-limite`}>
                {money(data.total.cost)} de {money(data.budget.monthly)} do limite do mês ({Math.round(used * 100)}%)
                {used >= 1 ? '. Limite atingido: o assistente está parado até o mês virar ou o limite subir.' : ''}
              </p>
              <div
                className={used >= 1 ? 'dlf-meter dlf-meter--over' : 'dlf-meter'}
                role="meter"
                aria-labelledby={`${ids}-limite`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.min(100, Math.round(used * 100))}
              >
                <span style={{ width: `${Math.min(100, used * 100)}%` }} />
              </div>
            </div>
          )}

          {!data.byDay.length ? (
            <Empty title="Nenhum uso no período" />
          ) : (
            <>
              <div>
                <h3 className="dlf-h3" style={{ marginBottom: '0.5rem' }}>
                  Por dia
                </h3>
                <div className="dlf-bars">
                  {data.byDay.map((d) => {
                    const value = data.currency ? d.cost : d.inputTokens + d.outputTokens;
                    return (
                      <div key={d.day} style={{ display: 'contents' }}>
                        <span className="dlf-muted">{new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', timeZone: 'UTC' }).format(new Date(`${d.day}T00:00:00Z`))}</span>
                        <span className="dlf-bar" style={{ width: `${maxDay ? (value / maxDay) * 100 : 0}%` }} aria-hidden />
                        <span className="dlf-num">{data.currency ? money(d.cost) : tokens(d)}</span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {(
                [
                  ['Por canal', data.byChannel.map((c) => ({ key: c.channel, label: channelLabel(c.channel), t: c }))],
                  ['Por modelo', data.byModel.map((m) => ({ key: m.model, label: m.model.slice(m.model.indexOf(':') + 1), t: m }))],
                ] as const
              ).map(([title, rows]) => (
                <div key={title} className="dlf-table-wrap">
                  <table className="dlf-table">
                    <caption className="dlf-sr-only">{title}</caption>
                    <thead>
                      <tr>
                        <th scope="col">{title}</th>
                        <th scope="col" className="dlf-num">
                          Execuções
                        </th>
                        <th scope="col" className="dlf-num">
                          Tokens
                        </th>
                        {data.currency && (
                          <th scope="col" className="dlf-num">
                            Custo
                          </th>
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.key}>
                          <td>{r.label}</td>
                          <td className="dlf-num">{formatNumber(r.t.runs, locale)}</td>
                          <td className="dlf-num">{tokens(r.t)}</td>
                          {data.currency && <td className="dlf-num">{money(r.t.cost)}</td>}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </>
          )}
        </>
      )}
    </Section>
  );
}
