import { useEffect, useState } from 'react';
import { useResource, useStudio, type AuditRecord, type Capability, type Text } from './api.js';
import { Badge, Button, channelLabel, Empty, formatDateTime, Loading, Notice, Section, showValue } from './ui.js';

const DECISIONS: Record<AuditRecord['decision'], { label: Text; tone: 'neutral' | 'success' | 'warning' | 'danger' }> = {
  auto: { label: ['On its own', 'Sozinho'], tone: 'neutral' },
  approved: { label: ['Approved', 'Aprovado'], tone: 'success' },
  rejected: { label: ['Rejected', 'Recusado'], tone: 'warning' },
  denied: { label: ['Blocked', 'Bloqueado'], tone: 'danger' },
  failed: { label: ['Failed', 'Falhou'], tone: 'danger' },
};

const PAGE = 50;

/** `encaminhar_atendente` → "Encaminhar atendente", quando a aplicação não dá um título. */
const humanize = (name: string) => {
  const text = name.replace(/_/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** O que o assistente fez ou tentou fazer, quem pediu, quem aprovou e qual regra decidiu. */
export function AuditLog() {
  const { client, labels, locale, tr } = useStudio();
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
    const name = r.actor?.name ?? (r.actor?.type === 'service' ? tr('Assistant', 'Assistente') : r.actor?.id ?? '—');
    const channel = r.channel ? channelLabel(r.channel, labels, tr) : null;
    return channel && r.channel !== 'app' ? `${name} · ${channel}` : name;
  };

  return (
    <Section title={tr('Audit', 'Auditoria')} description={tr('Every action that changes data or contacts someone: what was asked, by whom, and who approved it.', 'Cada ação que muda dados ou fala com alguém: o que foi pedido, por quem, e quem aprovou.')}>
      {error && <Notice tone="error">{error}</Notice>}
      {!records && loading && <Loading />}
      {records && !records.length && <Empty title={tr('Nothing recorded yet', 'Nada registrado ainda')} />}
      {!!records?.length && (
        <div className="dlf-table-wrap">
          <table className="dlf-table">
            <thead>
              <tr>
                <th scope="col">{tr('When', 'Quando')}</th>
                <th scope="col">{tr('Who', 'Quem')}</th>
                <th scope="col">{tr('What', 'O quê')}</th>
                <th scope="col">{tr('Decision', 'Decisão')}</th>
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
                        <dt>{tr('Action', 'Ação')}</dt>
                        <dd>{r.capability}</dd>
                        {r.rule && (
                          <>
                            <dt>{tr('Rule', 'Regra')}</dt>
                            <dd>{r.rule}</dd>
                          </>
                        )}
                        {r.error && (
                          <>
                            <dt>{tr('Error', 'Erro')}</dt>
                            <dd>{r.error}</dd>
                          </>
                        )}
                      </dl>
                    </details>
                  </td>
                  <td>
                    <Badge tone={DECISIONS[r.decision].tone}>{tr(...DECISIONS[r.decision].label)}</Badge>
                    {r.decidedBy && <p className="dlf-item-meta">{tr('by', 'por')} {r.decidedBy.name ?? r.decidedBy.id}</p>}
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
            {tr('Load more', 'Carregar mais')}
          </Button>
        </div>
      )}
    </Section>
  );
}
