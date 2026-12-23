import { useEffect, useId, useRef, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode } from 'react';
import { useStudio, type StudioLabels, type Text, type Translate } from './api.js';

export const cx = (...c: Array<string | false | null | undefined>) => c.filter(Boolean).join(' ');

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger' | 'ghost'; loading?: boolean };

export function Button({ variant = 'secondary', loading, className, children, disabled, ...props }: ButtonProps) {
  return (
    <button type="button" {...props} disabled={disabled || loading} aria-busy={loading || undefined} className={cx('dlf-button', `dlf-button--${variant}`, className)}>
      {loading && <span className="dlf-spinner" aria-hidden />}
      {children}
    </button>
  );
}

export function Field({ label, hint, error, children, htmlFor }: { label: string; hint?: ReactNode; error?: string | null; children: ReactNode; htmlFor: string }) {
  return (
    <div className="dlf-field">
      <label className="dlf-label" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {hint && <p className="dlf-hint">{hint}</p>}
      {error && (
        <p className="dlf-error-text" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'error' | 'success'; children: ReactNode }) {
  return (
    <div className={cx('dlf-notice', `dlf-notice--${tone}`)} role={tone === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="dlf-empty">
      <p className="dlf-empty-title">{title}</p>
      {children && <p className="dlf-muted">{children}</p>}
    </div>
  );
}

export function Section({ title, description, actions, children, id }: { title: string; description?: ReactNode; actions?: ReactNode; children: ReactNode; id?: string }) {
  const generated = useId();
  const headingId = `${id ?? generated}-titulo`;
  return (
    <section className="dlf-section" aria-labelledby={headingId}>
      <div className="dlf-section-head">
        <div>
          <h2 id={headingId} className="dlf-h2">
            {title}
          </h2>
          {description && <p className="dlf-muted dlf-measure">{description}</p>}
        </div>
        {actions && <div className="dlf-actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'accent' | 'danger' | 'success' | 'warning'; children: ReactNode }) {
  return <span className={cx('dlf-badge', `dlf-badge--${tone}`)}>{children}</span>;
}

export function Loading({ label }: { label?: string }) {
  const { tr } = useStudio();
  return (
    <p className="dlf-muted dlf-loading" role="status">
      <span className="dlf-spinner" aria-hidden /> {label ?? tr('Loading…', 'Carregando…')}
    </p>
  );
}

/** Abas acessíveis: setas, Home e End movem o foco entre elas. */
export function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: Array<{ id: T; label: string; count?: number }>; value: T; onChange: (id: T) => void; label: string }) {
  const { tr } = useStudio();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  // Em telas estreitas as abas rolam: a selecionada fica sempre à vista.
  useEffect(() => {
    refs.current[tabs.findIndex((t) => t.id === value)]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [value, tabs]);
  const onKeyDown = (e: KeyboardEvent, index: number) => {
    const last = tabs.length - 1;
    const next = e.key === 'ArrowRight' ? (index === last ? 0 : index + 1) : e.key === 'ArrowLeft' ? (index === 0 ? last : index - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? last : -1;
    if (next < 0) return;
    e.preventDefault();
    refs.current[next]?.focus();
    onChange(tabs[next]!.id);
  };
  return (
    <div className="dlf-tabs" role="tablist" aria-label={label}>
      {tabs.map((tab, i) => (
        <button
          key={tab.id}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="tab"
          id={`dlf-tab-${tab.id}`}
          aria-selected={tab.id === value}
          aria-controls={`dlf-panel-${tab.id}`}
          tabIndex={tab.id === value ? 0 : -1}
          className="dlf-tab"
          onClick={() => onChange(tab.id)}
          onKeyDown={(e) => onKeyDown(e, i)}
        >
          {tab.label}
          {!!tab.count && (
            <span className="dlf-tab-count">
              {tab.count}
              <span className="dlf-sr-only"> {tr('pending', 'pendentes')}</span>
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

const CHANNELS: Record<string, Text> = { app: ['Dashboard', 'Painel'], bot: ['Bot', 'Bot'], task: ['Automation', 'Automação'], api: ['API', 'API'], mcp: ['MCP', 'MCP'] };
/** Nome do canal: o que a aplicação deu ou o padrão. */
export const channelLabel = (channel: string, labels: StudioLabels, tr: Translate) => labels.channels?.[channel] ?? (CHANNELS[channel] ? tr(...CHANNELS[channel]) : channel);

export const formatDateTime = (iso: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
export const formatNumber = (n: number, locale: string) => new Intl.NumberFormat(locale).format(n);
export const formatMoney = (n: number, currency: string | null, locale: string) =>
  currency
    ? new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: n > 0 && n < 1 ? 4 : 2 }).format(n)
    : new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(n);

/** Valor de um campo de entrada para mostrar (texto curto, sem JSON cru quando dá). */
export const showValue = (v: unknown) => (typeof v === 'string' ? v : v === null || v === undefined ? '—' : JSON.stringify(v));
