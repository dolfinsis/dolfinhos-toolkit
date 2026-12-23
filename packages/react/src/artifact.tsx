import type { Artifact, ArtifactColumn, ArtifactValue } from '@dolfinhos/core/protocol';
import { useEffect, useId, useRef, useState } from 'react';

/** Cores das séries; troque com `--dlf-series-1` a `--dlf-series-4`. */
const SERIES = ['var(--dlf-series-1, #2563eb)', 'var(--dlf-series-2, #c2410c)', 'var(--dlf-series-3, #0f766e)', 'var(--dlf-series-4, #7c3aed)'];

export function formatArtifactValue(value: ArtifactValue, column: ArtifactColumn, locale = 'pt-BR') {
  if (value === null || value === '') return '—';
  if (typeof value === 'boolean') return /^pt\b/i.test(locale) ? (value ? 'Sim' : 'Não') : value ? 'Yes' : 'No';
  switch (column.type) {
    case 'money':
      return typeof value === 'number' ? new Intl.NumberFormat(locale, { style: 'currency', currency: column.currency ?? 'BRL' }).format(value) : String(value);
    case 'percent':
      return typeof value === 'number' ? new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(value) : String(value);
    case 'number':
      return typeof value === 'number' ? new Intl.NumberFormat(locale).format(value) : String(value);
    case 'date': {
      const d = new Date(String(value));
      // Só a data (`aaaa-mm-dd`) é lida como meia-noite UTC: mostra em UTC para não virar o dia anterior no Brasil.
      const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(String(value));
      return Number.isNaN(d.getTime())
        ? String(value)
        : new Intl.DateTimeFormat(locale, dateOnly ? { dateStyle: 'short', timeZone: 'UTC' } : { dateStyle: 'short', timeStyle: 'short' }).format(d);
    }
    default:
      return String(value);
  }
}

const numeric = (c?: ArtifactColumn) => c?.type === 'number' || c?.type === 'money' || c?.type === 'percent';

function ArtifactTable({ artifact, locale }: { artifact: Artifact; locale: string }) {
  return (
    <div className="dlf-artifact-scroll" style={{ overflowX: 'auto' }}>
      <table className="dlf-artifact-table" style={{ borderCollapse: 'collapse', width: '100%', fontVariantNumeric: 'tabular-nums' }}>
        <thead>
          <tr>
            {artifact.columns.map((c) => (
              <th key={c.key} scope="col" style={{ textAlign: numeric(c) ? 'right' : 'left', padding: '4px 8px', borderBottom: '1px solid currentColor' }}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {artifact.rows.map((row, i) => (
            <tr key={i}>
              {artifact.columns.map((c) => (
                <td key={c.key} style={{ textAlign: numeric(c) ? 'right' : 'left', padding: '4px 8px', borderBottom: '1px solid rgb(127 127 127 / 0.25)' }}>
                  {formatArtifactValue(row[c.key] ?? null, c, locale)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const H = 240;
const PAD = { top: 12, right: 12, bottom: 40, left: 64 };

/** Passo "redondo" (1, 2 ou 5 vezes uma potência de 10) para as marcas do eixo. */
function niceStep(span: number) {
  const raw = span / 4 || 1;
  const pow = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw)!;
}

function compact(value: number, column: ArtifactColumn, locale: string) {
  if (column.type === 'percent') return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(value);
  return new Intl.NumberFormat(locale, {
    notation: 'compact',
    maximumFractionDigits: 1,
    ...(column.type === 'money' ? { style: 'currency', currency: column.currency ?? 'BRL' } : {}),
  }).format(value);
}

function Chart({ artifact, locale, width: W }: { artifact: Artifact; locale: string; width: number }) {
  const { chart, rows, columns } = artifact;
  if (!chart) return null;
  const col = (key: string) => columns.find((c) => c.key === key) ?? { key, label: key };
  const labels = rows.map((r) => formatArtifactValue(r[chart.x] ?? null, col(chart.x), locale));
  const series = chart.y.map((key) => rows.map((r) => (typeof r[key] === 'number' ? (r[key] as number) : 0)));

  if (chart.type === 'pie') {
    const values = series[0] ?? [];
    const sum = values.reduce((a, b) => a + Math.max(b, 0), 0) || 1;
    let angle = -Math.PI / 2;
    const r = 90;
    return (
      <svg viewBox="0 0 400 200" style={{ width: '100%', maxWidth: 400, height: 'auto' }} aria-hidden="true">
        {values.map((v, i) => {
          const slice = (Math.max(v, 0) / sum) * Math.PI * 2;
          const [x1, y1] = [100 + r * Math.cos(angle), 100 + r * Math.sin(angle)];
          angle += slice;
          const [x2, y2] = [100 + r * Math.cos(angle), 100 + r * Math.sin(angle)];
          const d = slice >= Math.PI * 2 - 1e-6 ? `M100 10 A${r} ${r} 0 1 1 99.99 10 Z` : `M100 100 L${x1} ${y1} A${r} ${r} 0 ${slice > Math.PI ? 1 : 0} 1 ${x2} ${y2} Z`;
          return <path key={i} d={d} fill={SERIES[i % SERIES.length]} stroke="var(--dlf-surface, #fff)" strokeWidth={1} />;
        })}
        {values.slice(0, 8).map((v, i) => (
          <g key={i} transform={`translate(210 ${20 + i * 20})`}>
            <rect width={10} height={10} fill={SERIES[i % SERIES.length]} />
            <text x={16} y={9} fontSize={11} fill="currentColor">
              {labels[i]} · {Math.round((Math.max(v, 0) / sum) * 100)}%
            </text>
          </g>
        ))}
      </svg>
    );
  }

  const step0 = niceStep(Math.max(0, ...series.flat()) - Math.min(0, ...series.flat()));
  const max = Math.ceil(Math.max(0, ...series.flat()) / step0) * step0 || step0;
  const min = Math.floor(Math.min(0, ...series.flat()) / step0) * step0;
  const span = max - min || 1;
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const y = (v: number) => PAD.top + plotH - ((v - min) / span) * plotH;
  const step = plotW / Math.max(rows.length, 1);
  const ticks = Array.from({ length: Math.round(span / step0) + 1 }, (_, i) => min + i * step0);
  const yCol = col(chart.y[0]!);
  // Pula rótulos só quando não cabem (~6 px por letra no tamanho 10, até 12 letras).
  const labelW = Math.min(Math.max(...labels.map((l) => l.length), 1), 12) * 6 + 10;
  const every = Math.max(1, Math.ceil((rows.length * labelW) / plotW));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} style={{ display: 'block', maxWidth: '100%', height: 'auto' }} aria-hidden="true">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} stroke="currentColor" strokeOpacity={0.15} />
          <text x={PAD.left - 6} y={y(t) + 4} fontSize={10} textAnchor="end" fill="currentColor">
            {compact(t, yCol, locale)}
          </text>
        </g>
      ))}
      {chart.type === 'bar'
        ? series.map((values, s) =>
            values.map((v, i) => {
              const bw = (step * 0.7) / series.length;
              const x = PAD.left + i * step + step * 0.15 + s * bw;
              return <rect key={`${s}-${i}`} x={x} width={Math.max(bw - 1, 1)} y={Math.min(y(v), y(0))} height={Math.abs(y(v) - y(0))} fill={SERIES[s % SERIES.length]} />;
            }),
          )
        : series.map((values, s) => (
            <polyline
              key={s}
              fill="none"
              stroke={SERIES[s % SERIES.length]}
              strokeWidth={2}
              points={values.map((v, i) => `${PAD.left + i * step + step / 2},${y(v)}`).join(' ')}
            />
          ))}
      {labels.map((label, i) =>
        i % every === 0 ? (
          <text key={i} x={PAD.left + i * step + step / 2} y={H - PAD.bottom + 16} fontSize={10} textAnchor="middle" fill="currentColor">
            {label.length > 12 ? `${label.slice(0, 11)}…` : label}
          </text>
        ) : null,
      )}
      {chart.y.length > 1 &&
        chart.y.map((key, s) => (
          <g key={key} transform={`translate(${PAD.left + s * 120} ${H - 10})`}>
            <rect width={10} height={10} y={-9} fill={SERIES[s % SERIES.length]} />
            <text x={14} fontSize={11} fill="currentColor">
              {col(key).label}
            </text>
          </g>
        ))}
    </svg>
  );
}

/**
 * Tabela ou gráfico que um operador mostrou na conversa (`tool.artifact`).
 * O gráfico é desenhado em SVG sem dependências; os dados ficam numa tabela
 * logo abaixo, para leitores de tela e para conferir os números.
 */
export function ArtifactView({ artifact, locale = 'pt-BR', className }: { artifact: Artifact; locale?: string; className?: string }) {
  const id = useId();
  const ref = useRef<HTMLElement>(null);
  // O gráfico é desenhado na largura que tem (texto no tamanho real), não encolhido.
  const [width, setWidth] = useState(560);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const w = Math.round(entry?.contentRect.width ?? 0);
      if (w > 0) setWidth(Math.min(Math.max(w, 280), 720));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <figure ref={ref} className={['dlf-artifact', className].filter(Boolean).join(' ')} aria-labelledby={`${id}-t`} style={{ margin: 0 }}>
      <figcaption id={`${id}-t`} style={{ fontWeight: 600, marginBottom: 8 }}>
        {artifact.title}
      </figcaption>
      {artifact.kind === 'chart' && artifact.chart ? (
        <>
          <Chart artifact={artifact} locale={locale} width={width} />
          <details>
            <summary>{/^pt\b/i.test(locale) ? 'Ver os dados' : 'See the data'} ({artifact.rows.length})</summary>
            <ArtifactTable artifact={artifact} locale={locale} />
          </details>
        </>
      ) : (
        <ArtifactTable artifact={artifact} locale={locale} />
      )}
      {artifact.note && <p style={{ fontSize: '0.85em', opacity: 0.8, margin: '4px 0 0' }}>{artifact.note}</p>}
    </figure>
  );
}
