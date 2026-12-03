import { useEffect, useState } from 'react';
import { useResource, useStudio, type AuditRecord, type Capability } from './api.js';
import { Badge, Button, Empty, formatDateTime, Loading, Notice, Section, showValue } from './ui.js';

const DECISIONS: Record<AuditRecord['decision'], { label: string; tone: 'neutral' | 'success' | 'warning' | 'danger' }> = {
  auto: { label: 'Sozinho', tone: 'neutral' },
  approved: { label: 'Aprovado', tone: 'success' },
  rejected: { label: 'Recusado', tone: 'warning' },
  denied: { label: 'Bloqueado', tone: 'danger' },
  failed: { label: 'Falhou', tone: 'danger' },
};

const PAGE = 50;

const DEFAULT_CHANNELS: Record<string, string> = {
  app: 'Painel',
  bot: 'Bot',
  task: 'Automação',
  api: 'API',
  mcp: 'MCP',
};

/** `encaminhar_atendente` → "Encaminhar atendente", quando a aplicação não dá um título. */
const humanize = (name: string) => {
  const text = name.replace(/_/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** O que o assistente fez ou tentou fazer, quem pediu, quem aprovou e qual regra decidiu. */
export function AuditLog() {
  const { client, labels, locale } = useStudio();
  const [records, setRecords] = useState<AuditRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const capabilities = useResource(() => client.capabilities().catch(() => [] as Capability[]), [client]);
  const titles = new Map((capabilities.data ?? []).map((c) => [c.name, c.title]));

  async function load(before?: string) {
    setLoading(true);
    setError(null);
    try {
      const page = await client.audit({ limit: PAGE, ...(before ? { before } : {}) });
      setRecords((current) => (before ? [...(current ?? []), ...page] : page));
      setDone(page.length < PAGE);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  const who = (r: AuditRecord) => {
    const name = r.actor?.name ?? (r.actor?.type === 'service' ? 'Assistente' : r.actor?.id ?? '—');
    const channel = r.channel ? (labels.channels?.[r.channel] ?? DEFAULT_CHANNELS[r.channel] ?? r.channel) : null;
    return channel && r.channel !== 'app' ? `${name} · ${channel}` : name;
  };

  return (
    <Section title="Auditoria" description="Cada ação que muda dados ou fala com alguém: o que foi pedido, por quem, e quem aprovou.">
      {error && <Notice tone="error">{error}</Notice>}
      {!records && loading && <Loading />}
      {records && !records.length && <Empty title="Nada registrado ainda" />}
      {!!records?.length && (
        <div className="dlf-table-wrap">
          <table className="dlf-table">
            <thead>
              <tr>
                <th scope="col">Quando</th>
                <th scope="col">Quem</th>
                <th scope="col">O quê</th>
                <th scope="col">Decisão</th>
              </tr>
            </thead>
            <tbody>
              {records.map((r) => (
                <tr key={r.id}>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <time dateTime={r.at}>{formatDateTime(r.at, locale)}</time>
                  </td>
                  <td>{who(r)}</td>
                  <td style={{ minWidth: '14rem' }}>
                    <details className="dlf-details">
                      <summary style={{ color: 'inherit', fontSize: 'inherit' }}>{titles.get(r.capability) ?? humanize(r.capability)}</summary>
                      <dl className="dlf-dl">
                        {r.input && typeof r.input === 'object'
                          ? Object.entries(r.input as Record<string, unknown>).map(([k, v]) => (
                              <div key={k} style={{ display: 'contents' }}>
                                <dt>{k}</dt>
                                <dd>{showValue(v)}</dd>
                              </div>
                            ))
                          : null}
                        <dt>Ação</dt>
                        <dd>{r.capability}</dd>
                        {r.rule && (
                          <>
                            <dt>Regra</dt>
                            <dd>{r.rule}</dd>
                          </>
                        )}
                        {r.error && (
                          <>
                            <dt>Erro</dt>
                            <dd>{r.error}</dd>
                          </>
                        )}
                      </dl>
                    </details>
                  </td>
                  <td>
                    <Badge tone={DECISIONS[r.decision].tone}>{DECISIONS[r.decision].label}</Badge>
                    {r.decidedBy && <p className="dlf-item-meta">por {r.decidedBy.name ?? r.decidedBy.id}</p>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!!records?.length && !done && (
        <div>
          <Button loading={loading} onClick={() => load(records.at(-1)!.at)}>
            Carregar mais
          </Button>
        </div>
      )}
    </Section>
  );
}
