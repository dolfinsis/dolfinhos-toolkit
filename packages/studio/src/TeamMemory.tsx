import { useId, useState } from 'react';
import { useResource, useStudio, type Audience, type MemoryItem, type MemoryItemDraft, type MemoryKind } from './api.js';
import { Badge, Button, Empty, Field, formatDateTime, Loading, Notice, Section } from './ui.js';

const KINDS: Array<{ id: MemoryKind; label: string; plural: string; hint: string; empty: string }> = [
  {
    id: 'procedure',
    label: 'Procedimento',
    plural: 'Procedimentos',
    hint: 'Os passos em ordem, um por linha. O operador busca antes de planejar e usa como plano sugerido.',
    empty: 'Quando um operador termina uma tarefa de vários passos que vai se repetir, ele propõe o procedimento aqui.',
  },
  {
    id: 'restriction',
    label: 'Restrição',
    plural: 'Restrições',
    hint: 'O que nunca fazer, e por quê.',
    empty: 'Ex.: "Nunca enviar boleto por WhatsApp". Depois de uma recusa, o operador também pode propor uma.',
  },
  {
    id: 'preference',
    label: 'Preferência',
    plural: 'Preferências',
    hint: 'Como alguém gosta que o trabalho seja feito.',
    empty: 'Cada pessoa também pode pedir ao assistente: "lembre que prefiro resumo em tópicos".',
  },
  {
    id: 'episode',
    label: 'Histórico',
    plural: 'Histórico',
    hint: '',
    empty: 'Cada vez que um operador altera alguma coisa, o resumo do que foi feito fica aqui.',
  },
];
const kindInfo = (kind: MemoryKind) => KINDS.find((k) => k.id === kind)!;

interface Draft {
  id?: string;
  kind: MemoryKind;
  scope: MemoryItem['scope'];
  title: string;
  text: string;
  audience: Audience;
  /** `aaaa-mm-dd` ou vazio. */
  expires: string;
  /** Ação bloqueada de verdade (só restrição da empresa). */
  block: string;
  reason?: string;
}

const TENANT = { type: 'tenant', id: '' };
const isTenant = (scope: MemoryItem['scope']) => scope.type === 'tenant';
const blockOf = (item: MemoryItem) => {
  const c = item.deny?.capability;
  return typeof c === 'string' ? c : Array.isArray(c) && c.length === 1 ? c[0]! : '';
};
/** Fim do dia escolhido, no fuso de quem está editando. */
const endOfDay = (date: string) => new Date(`${date}T23:59:59`).toISOString();
const dayOf = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * Memória da equipe: o que os operadores seguem (procedimentos, restrições,
 * preferências) e o histórico do que fizeram. Propostas dos operadores só
 * valem depois de aprovadas aqui.
 */
export function TeamMemory() {
  const { client, labels, locale } = useStudio();
  const ids = useId();
  const items = useResource(() => client.memoryItems(), [client]);
  const operators = useResource(() => client.operators(), [client]);
  const capabilities = useResource(() => client.capabilities(), [client]);
  const [kind, setKind] = useState<MemoryKind>('procedure');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const scopeLabel = (scope: MemoryItem['scope']) => {
    if (isTenant(scope)) return 'Empresa toda';
    if (scope.type === 'operator') return `Operador ${operators.data?.find((o) => o.id === scope.id)?.name ?? scope.label ?? scope.id}`;
    return `${labels.subjects?.[scope.type] ?? scope.type}: ${scope.label ?? scope.id}`;
  };
  const now = Date.now();
  const expired = (item: MemoryItem) => !!item.expiresAt && Date.parse(item.expiresAt) <= now;
  const proposed = items.data?.filter((i) => i.status === 'proposed') ?? [];
  const shown = items.data?.filter((i) => i.status === 'active' && i.kind === kind) ?? [];
  const blockable = (capabilities.data ?? []).filter((c) => c.kind !== 'read');

  async function run(key: string, action: () => Promise<unknown>, done: string) {
    setBusy(key);
    setMessage(null);
    try {
      await action();
      setMessage({ tone: 'success', text: done });
      await items.reload();
      return true;
    } catch (e) {
      setMessage({ tone: 'error', text: e instanceof Error ? e.message : String(e) });
      return false;
    } finally {
      setBusy(null);
    }
  }

  const toDraft = (item: MemoryItem): Draft => ({
    id: item.id,
    kind: item.kind,
    scope: item.scope,
    title: item.title,
    text: item.text,
    audience: item.audience,
    expires: dayOf(item.expiresAt),
    block: blockOf(item),
    ...(item.reason ? { reason: item.reason } : {}),
  });

  async function save(status: 'active') {
    if (!draft) return;
    const canBlock = draft.kind === 'restriction' && isTenant(draft.scope);
    const body: MemoryItemDraft = {
      ...(draft.id ? { id: draft.id } : {}),
      kind: draft.kind,
      scope: draft.scope,
      title: draft.title.trim(),
      text: draft.text.trim(),
      audience: draft.audience,
      status,
      expiresAt: draft.expires ? endOfDay(draft.expires) : null,
      ...(canBlock && draft.block ? { deny: { capability: draft.block } } : {}),
      ...(draft.reason ? { reason: draft.reason } : {}),
    };
    const wasProposal = items.data?.find((i) => i.id === draft.id)?.status === 'proposed';
    const done = wasProposal ? `“${body.title}” aprovada com as mudanças.` : draft.id ? 'Memória salva. Vale a partir da próxima mensagem.' : 'Memória criada. Vale a partir da próxima mensagem.';
    if (await run('form', () => client.saveMemoryItem(body), done)) {
      setKind(draft.kind);
      setDraft(null);
    }
  }

  const approve = (item: MemoryItem) => run(item.id, () => client.saveMemoryItem({ ...item, status: 'active' }), `“${item.title}” aprovada. Os operadores já seguem.`);
  const remove = (item: MemoryItem, proposal: boolean) => {
    if (!window.confirm(proposal ? `Recusar a proposta “${item.title}”? Ela é apagada.` : `Apagar “${item.title}”? Os operadores deixam de usar isso.`)) return;
    void run(item.id, () => client.removeMemoryItem(item.id), proposal ? 'Proposta recusada.' : 'Memória apagada.');
  };

  const meta = (item: MemoryItem) => (
    <p className="dlf-item-meta">
      {scopeLabel(item.scope)}
      {item.createdBy?.name ? ` · por ${item.createdBy.name}` : item.createdBy?.type === 'operator' ? ' · por um operador' : ''}
      {' · '}
      <time dateTime={item.updatedAt}>{formatDateTime(item.updatedAt, locale)}</time>
      {item.expiresAt && !expired(item) ? ` · vale até ${new Date(item.expiresAt).toLocaleDateString(locale)}` : ''}
    </p>
  );

  return (
    <Section
      title="Memória da equipe"
      description="O que os operadores seguem e o que já fizeram. O que um operador propõe só passa a valer depois de aprovado aqui."
      actions={
        !draft && (
          <Button onClick={() => setDraft({ kind: kind === 'episode' ? 'procedure' : kind, scope: TENANT, title: '', text: '', audience: 'internal', expires: '', block: '' })} disabled={!!busy}>
            Nova memória
          </Button>
        )
      }
    >
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {items.error && <Notice tone="error">{items.error}</Notice>}
      {items.loading && !items.data && <Loading />}

      {draft && (
        <form
          className="dlf-form"
          aria-label={draft.id ? 'Editar memória' : 'Nova memória'}
          onSubmit={(e) => {
            e.preventDefault();
            void save('active');
          }}
        >
          {draft.reason && <Notice>Por que o operador propôs: {draft.reason}</Notice>}
          <div className="dlf-row">
            <Field label="Tipo" htmlFor={`${ids}-tipo`}>
              <select id={`${ids}-tipo`} className="dlf-select" value={draft.kind} disabled={!!draft.id} onChange={(e) => setDraft({ ...draft, kind: e.target.value as MemoryKind })}>
                {KINDS.filter((k) => k.id !== 'episode').map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Vale para" htmlFor={`${ids}-escopo`}>
              {isTenant(draft.scope) || draft.scope.type === 'operator' ? (
                <select
                  id={`${ids}-escopo`}
                  className="dlf-select"
                  value={draft.scope.type === 'operator' ? draft.scope.id : ''}
                  onChange={(e) => setDraft({ ...draft, scope: e.target.value ? { type: 'operator', id: e.target.value } : TENANT })}
                >
                  <option value="">A empresa toda</option>
                  {(operators.data ?? [])
                    .filter((o) => o.status === 'active' || o.id === draft.scope.id)
                    .map((o) => (
                      <option key={o.id} value={o.id}>
                        Só o operador {o.name}
                      </option>
                    ))}
                </select>
              ) : (
                <input id={`${ids}-escopo`} className="dlf-input" readOnly value={scopeLabel(draft.scope)} />
              )}
            </Field>
          </div>
          <Field label="Título" htmlFor={`${ids}-titulo`}>
            <input id={`${ids}-titulo`} className="dlf-input" required maxLength={120} autoComplete="off" placeholder="Ex.: Reembolso…" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
          </Field>
          <Field
            label="Texto"
            htmlFor={`${ids}-texto`}
            hint={`${kindInfo(draft.kind).hint} ${isTenant(draft.scope) ? 'Vale para todos os operadores.' : draft.scope.type === 'operator' ? 'Vale só para esse operador.' : ''}`.trim()}
          >
            <textarea id={`${ids}-texto`} className="dlf-textarea" required rows={draft.kind === 'procedure' ? 8 : 3} maxLength={4000} value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
          </Field>
          {draft.kind === 'restriction' && isTenant(draft.scope) && (
            <Field label="Bloquear de verdade (opcional)" htmlFor={`${ids}-bloqueio`} hint="Além de entrar nas instruções, a ação escolhida fica negada para todos os operadores, sem depender do modelo.">
              <select id={`${ids}-bloqueio`} className="dlf-select" value={draft.block} onChange={(e) => setDraft({ ...draft, block: e.target.value })}>
                <option value="">Não bloquear nenhuma ação</option>
                {blockable.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.title ?? c.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <div className="dlf-row">
            <Field label="Quem vê" htmlFor={`${ids}-publico`}>
              <select id={`${ids}-publico`} className="dlf-select" value={draft.audience} onChange={(e) => setDraft({ ...draft, audience: e.target.value as Audience })}>
                <option value="internal">Só a equipe</option>
                <option value="all">Equipe e bot de atendimento</option>
              </select>
            </Field>
            <Field label="Vale até (opcional)" htmlFor={`${ids}-validade`}>
              <input id={`${ids}-validade`} className="dlf-input" type="date" value={draft.expires} onChange={(e) => setDraft({ ...draft, expires: e.target.value })} />
            </Field>
          </div>
          <div className="dlf-actions">
            <Button type="submit" variant="primary" loading={busy === 'form'} disabled={draft.title.trim().length < 2 || draft.text.trim().length < 3}>
              {draft.id && items.data?.find((i) => i.id === draft.id)?.status === 'proposed' ? 'Aprovar com as mudanças' : 'Salvar'}
            </Button>
            <Button variant="ghost" onClick={() => setDraft(null)}>
              Cancelar
            </Button>
          </div>
        </form>
      )}

      {!!proposed.length && (
        <div>
          <h3 className="dlf-h3" style={{ marginBottom: '0.5rem' }}>
            Para revisar ({proposed.length})
          </h3>
          <ul className="dlf-list">
            {proposed.map((item) => (
              <li key={item.id} className="dlf-item">
                <div className="dlf-item-row">
                  <div style={{ minWidth: 0 }}>
                    <p className="dlf-item-title">
                      <Badge tone="warning">{kindInfo(item.kind).label}</Badge> {item.title}
                    </p>
                    <p className="dlf-measure" style={{ whiteSpace: 'pre-line', margin: '0.25rem 0' }}>
                      {item.text}
                    </p>
                    {item.reason && <p className="dlf-item-meta">Por quê: {item.reason}</p>}
                    {meta(item)}
                  </div>
                  <div className="dlf-actions">
                    <Button variant="primary" loading={busy === item.id} disabled={!!busy} onClick={() => void approve(item)}>
                      Aprovar
                    </Button>
                    <Button variant="ghost" disabled={!!busy} onClick={() => setDraft(toDraft(item))}>
                      Editar
                    </Button>
                    <Button variant="ghost" disabled={!!busy} onClick={() => remove(item, true)}>
                      Recusar
                    </Button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {items.data && (
        <div>
          <div className="dlf-row" style={{ alignItems: 'end', marginBottom: '0.5rem' }}>
            <Field label="Mostrar" htmlFor={`${ids}-mostrar`}>
              <select id={`${ids}-mostrar`} className="dlf-select" value={kind} onChange={(e) => setKind(e.target.value as MemoryKind)}>
                {KINDS.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.plural} ({items.data!.filter((i) => i.status === 'active' && i.kind === k.id).length})
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {!shown.length ? (
            <Empty title={`Nada em ${kindInfo(kind).plural.toLowerCase()}`}>{kindInfo(kind).empty}</Empty>
          ) : (
            <ul className="dlf-list">
              {shown.map((item) => (
                <li key={item.id} className="dlf-item">
                  <div className="dlf-item-row">
                    <div style={{ minWidth: 0 }}>
                      <p className="dlf-item-title">{item.title}</p>
                      <p className="dlf-measure" style={{ whiteSpace: 'pre-line', margin: '0.25rem 0' }}>
                        {item.text}
                      </p>
                      {meta(item)}
                    </div>
                    <div className="dlf-actions">
                      {expired(item) && <Badge tone="danger">Venceu</Badge>}
                      {blockOf(item) && <Badge tone="accent">Bloqueia {capabilities.data?.find((c) => c.name === blockOf(item))?.title ?? blockOf(item)}</Badge>}
                      {item.audience === 'all' && <Badge>Bot também vê</Badge>}
                      {item.kind !== 'episode' && (
                        <Button variant="ghost" disabled={!!busy} onClick={() => setDraft(toDraft(item))}>
                          Editar
                        </Button>
                      )}
                      <Button variant="ghost" loading={busy === item.id} disabled={!!busy} onClick={() => remove(item, false)}>
                        Apagar
                      </Button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Section>
  );
}
