import { useEffect, useState } from 'react';
import { useLive, useResource, useStudio, type ApprovalItem } from './api.js';
import { Button, Empty, formatDateTime, Loading, Notice, Section, showValue } from './ui.js';

export interface ApprovalsInboxProps {
  /** Recarrega a cada tantos ms. Padrão: 30 s. `0` desliga. */
  refreshMs?: number;
  /** Depois de cada decisão (ex.: atualizar um contador no menu ou mostrar um aviso). */
  onDecided?: (args: { item: ApprovalItem; approved: boolean; reply: string }) => void;
  /** Quando a lista muda (ex.: o contador do menu). */
  onCount?: (count: number) => void;
}

/** O que bots e automações pediram para fazer. Nada acontece até alguém aprovar. */
export function ApprovalsInbox({ refreshMs = 30_000, onDecided, onCount }: ApprovalsInboxProps) {
  const { client, labels, locale, navigate } = useStudio();
  const list = useResource(() => client.approvals(), [client]);
  useLive('approvals.changed', list.reload);
  const [busy, setBusy] = useState<{ key: string; approved: boolean } | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!refreshMs) return;
    const timer = setInterval(() => void list.reload(), refreshMs);
    return () => clearInterval(timer);
  }, [refreshMs, list.reload]);

  useEffect(() => {
    if (list.data) onCount?.(list.data.length);
  }, [list.data, onCount]);

  const origin = (item: ApprovalItem) => {
    const meta = item.meta ?? {};
    const channel = labels.channels?.[item.channel ?? ''] ?? (item.channel === 'bot' ? 'Bot' : 'Automação');
    const who = typeof meta.contato === 'string' ? `, conversando com ${meta.contato}` : '';
    const what = typeof meta.automation === 'string' ? ` “${meta.automation}”` : '';
    return `${channel}${what}${who}`;
  };

  async function decide(item: ApprovalItem, approved: boolean) {
    const key = `${item.sessionId}:${item.pendingApproval.executionId}`;
    setBusy({ key, approved });
    setMessage(null);
    try {
      const result = await client.decide(item, approved);
      const reply = result.text?.trim() ?? '';
      setMessage({ tone: 'success', text: `${approved ? 'Aprovado e feito.' : 'Recusado.'}${reply && item.channel === 'bot' ? ` Resposta enviada ao cliente: “${reply}”` : ''}` });
      onDecided?.({ item, approved, reply });
    } catch (e) {
      const status = (e as { status?: number }).status;
      setMessage({ tone: 'error', text: status === 404 ? 'Alguém da equipe já decidiu este pedido.' : e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
      await list.reload();
    }
  }

  return (
    <Section title="Aprovações" description="O que o bot e as automações de IA pediram para fazer. Nada acontece até alguém da equipe aprovar.">
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {list.error && <Notice tone="error">{list.error}</Notice>}
      {list.loading && !list.data && <Loading />}
      {list.data && !list.data.length && (
        <Empty title="Nenhum pedido esperando">Quando o bot ou uma automação quiser fazer algo que pede aprovação, o pedido aparece aqui.</Empty>
      )}
      {!!list.data?.length && (
        <ul className="dlf-list" aria-label="Pedidos esperando aprovação">
          {list.data.map((item) => {
            const p = item.pendingApproval;
            const key = `${item.sessionId}:${p.executionId}`;
            const args = p.args && typeof p.args === 'object' ? Object.entries(p.args as Record<string, unknown>) : [];
            const link = labels.approvalLink?.(item);
            const mine = busy?.key === key;
            return (
              <li key={key} className="dlf-item">
                <div>
                  <p className="dlf-item-title">{p.summary ?? p.title ?? p.toolName}</p>
                  <p className="dlf-item-meta">
                    {p.summary && p.title ? `${p.title} · ` : ''}
                    {origin(item)} · <time dateTime={item.updatedAt}>{formatDateTime(item.updatedAt, locale)}</time>
                  </p>
                </div>
                {args.length > 0 && (
                  <details className="dlf-details">
                    <summary>Ver os dados do pedido</summary>
                    <dl className="dlf-dl">
                      {args.map(([k, v]) => (
                        <div key={k} style={{ display: 'contents' }}>
                          <dt>{k}</dt>
                          <dd>{showValue(v)}</dd>
                        </div>
                      ))}
                    </dl>
                  </details>
                )}
                <div className="dlf-item-row">
                  <div className="dlf-actions">
                    <Button variant="primary" loading={mine && busy.approved} disabled={!!busy} onClick={() => decide(item, true)}>
                      Aprovar
                    </Button>
                    <Button loading={mine && !busy.approved} disabled={!!busy} onClick={() => decide(item, false)}>
                      Recusar
                    </Button>
                  </div>
                  {link && (
                    <a
                      className="dlf-link"
                      href={link.href}
                      onClick={(e) => {
                        if (!navigate || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                        e.preventDefault();
                        navigate(link.href);
                      }}
                    >
                      {link.label}
                    </a>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
