import { AVATAR_COLORS, HEAD_SHAPES, type AvatarSpec, type HeadShape } from '@dolfinhos/avatar';
import { OperatorHead } from '@dolfinhos/avatar/react';
import { useId, useMemo, useState } from 'react';
import { useResource, useStudio, type CatalogDiff, type Kind, type OperatorCatalogIssue, type Operator, type OperatorDraft, type OperatorSelector, type OperatorStats, type OperatorStatus } from './api.js';
import { Badge, Button, Empty, Field, formatDateTime, formatMoney, formatNumber, Loading, Notice, Section } from './ui.js';

const CHIEF = 'chefe';

const SHAPE_LABELS: Record<HeadShape, string> = {
  square: 'Quadrado',
  tab: 'Aba',
  circle: 'Círculo',
  capsule: 'Cápsula',
  egg: 'Ovo',
  pebble: 'Seixo',
  hexagon: 'Hexágono',
  drop: 'Gota',
};
const COLOR_LABELS: Record<string, string> = {
  '#2563eb': 'Azul',
  '#0284c7': 'Azul-céu',
  '#0f766e': 'Petróleo',
  '#15803d': 'Verde',
  '#4d7c0f': 'Verde-oliva',
  '#a16207': 'Âmbar',
  '#c2410c': 'Laranja queimado',
  '#dc2626': 'Vermelho',
  '#e11d48': 'Carmim',
  '#be123c': 'Vinho',
  '#db2777': 'Rosa',
  '#c026d3': 'Magenta',
  '#9333ea': 'Roxo',
  '#7c3aed': 'Violeta',
  '#4f46e5': 'Índigo',
  '#475569': 'Cinza-azulado',
};
const KIND_LABELS: Record<Kind, string> = { read: 'Consultar', create: 'Criar', update: 'Editar', delete: 'Excluir', action: 'Executar ações', send: 'Enviar mensagens' };
const STATUS: Record<OperatorStatus, { label: string; tone: 'success' | 'neutral' | 'warning' | 'danger' }> = {
  active: { label: 'Ativo', tone: 'success' },
  paused: { label: 'Pausado', tone: 'neutral' },
  proposed: { label: 'Proposto', tone: 'warning' },
  archived: { label: 'Arquivado', tone: 'neutral' },
};

interface Draft {
  id?: string;
  version?: number;
  name: string;
  role: string;
  description: string;
  persona: string;
  avatar: AvatarSpec;
  /** Áreas e permissões editadas na tela; `null` mantém a seleção avançada que veio do servidor. */
  tags: string[];
  kinds: Kind[];
  advanced: OperatorSelector[] | null;
  restrictions: string;
  /** Campos de número como texto (vazio = sem limite). */
  limits: { actionsPerRun: string; callsPerMinute: string; dailyCost: string };
}

const NO_LIMITS = { actionsPerRun: '', callsPerMinute: '', dailyCost: '' };
const limitText = (n: number | undefined) => (n === undefined ? '' : String(n));

/** A tela edita um seletor simples (etiquetas + tipos); outro formato fica como está até alguém mexer nas áreas. */
function toDraft(op: Operator): Draft {
  const [only, ...rest] = op.capabilities;
  const simple = !rest.length && (!only || (!only.names?.length && !only.entities?.length && !only.exclude?.length));
  return {
    id: op.id,
    version: op.version,
    name: op.name,
    role: op.role,
    description: op.description ?? '',
    persona: op.persona ?? '',
    avatar: op.avatar,
    tags: simple ? (only?.tags ?? []) : [],
    kinds: simple ? (only?.kinds ?? []) : [],
    advanced: simple ? null : op.capabilities,
    restrictions: op.restrictions.join('\n'),
    limits: { actionsPerRun: limitText(op.limits?.actionsPerRun), callsPerMinute: limitText(op.limits?.callsPerMinute), dailyCost: limitText(op.limits?.dailyCost) },
  };
}

function fromDraft(d: Draft): OperatorDraft {
  const capabilities: OperatorSelector[] = d.advanced ?? (d.tags.length ? [{ tags: d.tags, ...(d.kinds.length ? { kinds: d.kinds } : {}) }] : []);
  return {
    ...(d.id ? { id: d.id } : {}),
    ...(d.version ? { version: d.version } : {}),
    name: d.name.trim(),
    role: d.role.trim(),
    description: d.description.trim(),
    persona: d.persona.trim(),
    avatar: d.avatar,
    capabilities,
    restrictions: d.restrictions
      .split('\n')
      .map((r) => r.trim())
      .filter(Boolean),
    // Sempre manda o objeto: vazio tira os limites que existiam.
    limits: Object.fromEntries(
      Object.entries(d.limits)
        .map(([k, v]) => [k, Number(v.replace(',', '.'))] as const)
        .filter(([, v]) => Number.isFinite(v) && v > 0),
    ),
  };
}

const blank = (n: number): Draft => ({
  name: '',
  role: '',
  description: '',
  persona: '',
  avatar: { shape: HEAD_SHAPES[n % HEAD_SHAPES.length]!, color: AVATAR_COLORS[(n * 5) % AVATAR_COLORS.length]! },
  tags: [],
  kinds: ['read'],
  advanced: null,
  restrictions: '',
  limits: NO_LIMITS,
});

const FIELD: Record<'kind' | 'risk' | 'parameters', string> = { kind: 'tipo', risk: 'risco', parameters: 'parâmetros' };

/** O que mudou nas ações da aplicação na última subida, para revisar regras e operadores. */
function CatalogNotice({ diff, locale }: { diff: CatalogDiff; locale: string }) {
  const lines = [
    diff.added.length ? `Entraram: ${diff.added.join(', ')}.` : '',
    diff.removed.length ? `Saíram: ${diff.removed.join(', ')}.` : '',
    diff.changed.length ? `Mudaram: ${diff.changed.map((c) => `${c.name} (${c.fields.map((f) => FIELD[f]).join(', ')})`).join(', ')}.` : '',
  ].filter(Boolean);
  return (
    <Notice>
      <strong>
        As ações da aplicação mudaram em <time dateTime={diff.at}>{formatDateTime(diff.at, locale)}</time>.
      </strong>{' '}
      {lines.join(' ')} Confira se as regras e as áreas dos operadores continuam certas.
    </Notice>
  );
}

function IssueLine({ issue }: { issue: OperatorCatalogIssue }) {
  return (
    <p className="dlf-item-meta">
      <Badge tone="warning">{issue.empty ? 'Sem ações' : 'Ações que sumiram'}</Badge>{' '}
      {issue.empty ? 'Nenhuma ação combina mais com as áreas.' : `Não existem mais: ${issue.missing.join(', ')}.`}
    </p>
  );
}

/** A equipe de operadores da empresa: quem é cada um, o que pode fazer e o que nunca faz. */
export function OperatorsTeam() {
  const { client, locale } = useStudio();
  const operators = useResource(() => client.operators(), [client]);
  const capabilities = useResource(() => client.capabilities(), [client]);
  const changes = useResource(() => client.capabilityChanges(), [client]);
  const issues = new Map((changes.data?.operators ?? []).map((i) => [i.operatorId, i]));
  // Mostra a última mudança das ações por 30 dias.
  const latest = changes.data?.history[0];
  const recent = latest && Date.now() - Date.parse(latest.at) < 30 * 86_400_000 ? latest : null;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const tags = useMemo(() => [...new Set((capabilities.data ?? []).flatMap((c) => c.tags))].sort(), [capabilities.data]);
  const list = operators.data ?? [];
  const proposed = list.filter((o) => o.status === 'proposed');
  const team = list.filter((o) => o.status === 'active' || o.status === 'paused');

  async function run(key: string, action: () => Promise<unknown>, success: string) {
    setSaving(key);
    setMessage(null);
    try {
      await action();
      setMessage({ tone: 'success', text: success });
      await operators.reload();
      return true;
    } catch (e) {
      setMessage({ tone: 'error', text: e instanceof Error ? e.message : String(e) });
      // Conflito de versão: recarrega para a pessoa ver o que mudou.
      await operators.reload();
      return false;
    } finally {
      setSaving(null);
    }
  }

  const setStatus = (op: Operator, status: OperatorStatus, success: string) =>
    run(op.id, () => client.saveOperator({ ...fromDraft(toDraft(op)), status }), success);

  async function save() {
    if (!draft) return;
    const ok = await run('form', () => client.saveOperator(fromDraft(draft)), draft.id ? 'Operador salvo. Vale a partir da próxima mensagem.' : 'Operador criado e ativo.');
    if (ok) setDraft(null);
  }

  return (
    <div className="dlf-stack">
      <Section
        title="Operadores"
        description="A equipe de IA da empresa. O operador-chefe conversa e distribui o trabalho; cada operador só usa as ações das áreas dele, e toda ação continua passando pelas regras e aprovações."
        actions={
          !draft && (
            <Button onClick={() => setDraft(blank(list.length))} disabled={!!saving || operators.loading}>
              Novo operador
            </Button>
          )
        }
      >
        {message && <Notice tone={message.tone}>{message.text}</Notice>}
        {recent && <CatalogNotice diff={recent} locale={locale} />}
        {operators.error && <Notice tone="error">{operators.error}</Notice>}
        {operators.loading && !operators.data && <Loading />}

        {!!proposed.length && (
          <div className="dlf-stack" aria-label="Propostas">
            <p className="dlf-label">Propostas do chefe, esperando sua decisão</p>
            <ul className="dlf-list">
              {proposed.map((op) => (
                <li key={op.id} className="dlf-item">
                  <div className="dlf-item-row">
                    <div className="dlf-identity">
                      <OperatorHead avatar={op.avatar} size={40} expression="waiting" />
                      <div style={{ minWidth: 0 }}>
                        <p className="dlf-item-title">
                          {op.name} <span className="dlf-muted">· {op.role}</span>
                        </p>
                        {op.reason && <p className="dlf-item-meta">Motivo: {op.reason}</p>}
                        <p className="dlf-item-meta">Áreas: {areas(op)}</p>
                      </div>
                    </div>
                    <div className="dlf-actions">
                      <Button variant="ghost" disabled={!!saving} onClick={() => setDraft(toDraft(op))}>
                        Revisar
                      </Button>
                      <Button variant="ghost" loading={saving === op.id} disabled={!!saving} onClick={() => setStatus(op, 'archived', `Proposta de ${op.name} recusada.`)}>
                        Recusar
                      </Button>
                      <Button variant="primary" disabled={!!saving} onClick={() => setStatus(op, 'active', `${op.name} entrou na equipe.`)}>
                        Ativar
                      </Button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        {!!team.length && (
          <ul className="dlf-list">
            {team.map((op) => (
              <li key={op.id} className="dlf-item">
                <div className="dlf-item-row">
                  <div className="dlf-identity">
                    <OperatorHead avatar={op.avatar} size={40} expression={op.status === 'paused' ? 'sleeping' : 'idle'} />
                    <div style={{ minWidth: 0 }}>
                      <p className="dlf-item-title">
                        {op.name} <span className="dlf-muted">· {op.role}</span>
                      </p>
                      <p className="dlf-item-meta">
                        {op.id === CHIEF ? 'Usa as consultas e distribui o trabalho' : `Áreas: ${areas(op)}`} · atualizado em{' '}
                        <time dateTime={op.updatedAt}>{formatDateTime(op.updatedAt, locale)}</time>
                      </p>
                      {issues.get(op.id) && <IssueLine issue={issues.get(op.id)!} />}
                    </div>
                  </div>
                  <div className="dlf-actions">
                    <Badge tone={STATUS[op.status].tone}>{op.id === CHIEF ? 'Chefe' : STATUS[op.status].label}</Badge>
                    <Button variant="ghost" disabled={!!saving} onClick={() => setDraft(toDraft(op))}>
                      Editar
                    </Button>
                    {op.id !== CHIEF && (
                      <Button
                        variant="ghost"
                        loading={saving === op.id}
                        disabled={!!saving}
                        onClick={() => (op.status === 'active' ? setStatus(op, 'paused', `${op.name} pausado.`) : setStatus(op, 'active', `${op.name} voltou ao trabalho.`))}
                      >
                        {op.status === 'active' ? 'Pausar' : 'Retomar'}
                      </Button>
                    )}
                    {op.id !== CHIEF && (
                      <Button
                        variant="ghost"
                        disabled={!!saving}
                        onClick={() => window.confirm(`Arquivar ${op.name}? Ele sai da equipe; o histórico fica na auditoria.`) && setStatus(op, 'archived', `${op.name} arquivado.`)}
                      >
                        Arquivar
                      </Button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}

        {draft && <OperatorForm draft={draft} tags={tags} tagsLoading={capabilities.loading} saving={saving === 'form'} onChange={setDraft} onSave={save} onCancel={() => setDraft(null)} />}
      </Section>
      <OperatorsPerformance />
    </div>
  );
}

/** Minutos, horas ou dias, arredondado: "45 min", "3 h", "2 dias". */
function formatDuration(ms: number, locale: string) {
  const minutes = ms / 60_000;
  const unit = (value: number, u: 'minute' | 'hour' | 'day') =>
    new Intl.NumberFormat(locale, { style: 'unit', unit: u, unitDisplay: u === 'day' ? 'long' : 'short', maximumFractionDigits: 0 }).format(Math.max(1, Math.round(value)));
  if (minutes < 60) return unit(minutes, 'minute');
  if (minutes < 48 * 60) return unit(minutes / 60, 'hour');
  return unit(minutes / 1440, 'day');
}

/** Desempenho de cada operador: o que fez, quanto foi aprovado ou recusado, erros, tarefas e custo. */
function OperatorsPerformance() {
  const { client, locale } = useStudio();
  const ids = useId();
  const [days, setDays] = useState(30);
  const stats = useResource(() => {
    const now = Date.now();
    return client.operatorStats({ from: new Date(now - days * 86_400_000).toISOString(), to: new Date(now + 60_000).toISOString() });
  }, [client, days]);
  const data = stats.data;
  const rows = (data?.operators ?? []).filter((o) => o.status !== 'proposed' && (o.status !== 'archived' || o.actions > 0 || o.usage.calls > 0));
  const quiet = rows.every((o) => !o.actions && !o.usage.calls && !o.tasksDone);
  const n = (v: number) => formatNumber(v, locale);
  const rate = (o: OperatorStats) => {
    const decided = o.approved + o.rejected;
    return decided ? `${Math.round((o.approved / decided) * 100)}% de ${n(decided)}` : '—';
  };

  return (
    <Section
      title="Desempenho"
      description="O que cada operador fez no período. Aprovação conta só as ações que pediram alguém; barradas são as que uma regra ou limite impediu."
      actions={
        <Field label="Período" htmlFor={`${ids}-periodo`}>
          <select id={`${ids}-periodo`} className="dlf-select" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={7}>Últimos 7 dias</option>
            <option value={30}>Últimos 30 dias</option>
          </select>
        </Field>
      }
    >
      {stats.error && <Notice tone="error">{stats.error}</Notice>}
      {stats.loading && !data && <Loading />}
      {data && quiet && <Empty title="Nenhuma atividade no período">Quando os operadores trabalharem, as ações, tarefas e custos aparecem aqui.</Empty>}
      {data && !quiet && (
        <div className="dlf-table-wrap">
          <table className="dlf-table">
            <caption className="dlf-sr-only">Desempenho dos operadores nos últimos {days} dias</caption>
            <thead>
              <tr>
                <th scope="col">Operador</th>
                <th scope="col" className="dlf-num">Ações</th>
                <th scope="col" className="dlf-num">Aprovação</th>
                <th scope="col" className="dlf-num">Barradas</th>
                <th scope="col" className="dlf-num">Erros</th>
                <th scope="col" className="dlf-num">Tarefas concluídas</th>
                <th scope="col" className="dlf-num">Tempo médio</th>
                <th scope="col" className="dlf-num">{data.currency ? 'Custo' : 'Chamadas de IA'}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((o) => (
                <tr key={o.operatorId}>
                  <th scope="row">
                    {o.name} <span className="dlf-muted">· {o.role}</span>
                  </th>
                  <td className="dlf-num">{n(o.actions)}</td>
                  <td className="dlf-num">{rate(o)}</td>
                  <td className="dlf-num">{n(o.denied)}</td>
                  <td className="dlf-num">{o.errors ? <Badge tone="danger">{n(o.errors)}</Badge> : '0'}</td>
                  <td className="dlf-num">{n(o.tasksDone)}</td>
                  <td className="dlf-num">{o.avgTaskMs === null ? '—' : formatDuration(o.avgTaskMs, locale)}</td>
                  <td className="dlf-num">{data.currency ? formatMoney(o.usage.cost, data.currency, locale) : n(o.usage.calls)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

function areas(op: Operator) {
  const all = op.capabilities.flatMap((s) => [...(s.tags ?? []), ...(s.entities ?? []), ...(s.names ?? [])]);
  return all.length ? all.join(', ') : 'nenhuma ainda';
}

function OperatorForm({
  draft,
  tags,
  tagsLoading,
  saving,
  onChange,
  onSave,
  onCancel,
}: {
  draft: Draft;
  tags: string[];
  tagsLoading: boolean;
  saving: boolean;
  onChange: (d: Draft) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const ids = useId();
  const chief = draft.id === CHIEF;
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  const setAvatar = (patch: Partial<AvatarSpec>) => set({ avatar: { ...draft.avatar, ...patch } });
  const toggle = <T,>(list: T[], value: T) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);
  const noAreas = !chief && !draft.advanced && !draft.tags.length;

  return (
    <form
      className="dlf-form"
      aria-label={draft.id ? `Editar ${draft.name}` : 'Novo operador'}
      onSubmit={(e) => {
        e.preventDefault();
        onSave();
      }}
    >
      <div className="dlf-inline" style={{ gap: 16 }}>
        <OperatorHead avatar={draft.avatar} size={72} expression="happy" {...(draft.name ? { title: draft.name } : {})} />
        <div className="dlf-inline" aria-hidden="true">
          {(['thinking', 'working', 'waiting'] as const).map((e) => (
            <OperatorHead key={e} avatar={draft.avatar} size={32} expression={e} />
          ))}
        </div>
      </div>

      <div className="dlf-row">
        <Field label="Nome" htmlFor={`${ids}-nome`}>
          <input id={`${ids}-nome`} className="dlf-input" required maxLength={40} autoComplete="off" placeholder="Ex.: Marina…" value={draft.name} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <Field label="Função" htmlFor={`${ids}-funcao`}>
          <input id={`${ids}-funcao`} className="dlf-input" required maxLength={60} autoComplete="off" placeholder="Ex.: Atendimento N1…" value={draft.role} onChange={(e) => set({ role: e.target.value })} />
        </Field>
      </div>

      <fieldset className="dlf-field" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="dlf-label">Formato da cabeça</legend>
        <div className="dlf-inline">
          {HEAD_SHAPES.map((shape) => (
            <label key={shape} className="dlf-choice dlf-pick">
              <input type="radio" name={`${ids}-forma`} checked={draft.avatar.shape === shape} onChange={() => setAvatar({ shape })} />
              <OperatorHead avatar={{ ...draft.avatar, shape }} size={32} animated={false} />
              <span>{SHAPE_LABELS[shape]}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="dlf-field" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="dlf-label">Cor</legend>
        <div className="dlf-inline">
          {AVATAR_COLORS.map((color) => (
            <label key={color} className="dlf-choice dlf-pick" title={COLOR_LABELS[color]}>
              <input type="radio" name={`${ids}-cor`} checked={draft.avatar.color.toLowerCase() === color} onChange={() => setAvatar({ color })} />
              <span aria-hidden="true" style={{ display: 'inline-block', width: 20, height: 20, borderRadius: 6, background: color }} />
              <span className="dlf-sr-only">{COLOR_LABELS[color]}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <Field label="Quando acionar" htmlFor={`${ids}-descricao`} hint="O chefe lê isto para decidir quem faz o quê.">
        <input
          id={`${ids}-descricao`}
          className="dlf-input"
          maxLength={300}
          autoComplete="off"
          placeholder="Ex.: chamados de clientes, segunda via e status de atendimento…"
          value={draft.description}
          onChange={(e) => set({ description: e.target.value })}
        />
      </Field>

      {!chief && (
        <fieldset className="dlf-field" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="dlf-label">Áreas</legend>
          {draft.advanced ? (
            <Notice>
              Este operador usa uma seleção avançada de ações ({draft.advanced.length} {draft.advanced.length === 1 ? 'regra' : 'regras'}).{' '}
              <Button variant="ghost" onClick={() => set({ advanced: null })}>
                Trocar por áreas
              </Button>
            </Notice>
          ) : tagsLoading ? (
            <Loading label="Carregando áreas…" />
          ) : !tags.length ? (
            <Notice>A aplicação ainda não marcou as ações com etiquetas. Peça ao time técnico para etiquetar as rotas.</Notice>
          ) : (
            <div className="dlf-inline">
              {tags.map((tag) => (
                <label key={tag} className="dlf-choice">
                  <input type="checkbox" checked={draft.tags.includes(tag)} onChange={() => set({ tags: toggle(draft.tags, tag) })} />
                  <span>{tag}</span>
                </label>
              ))}
            </div>
          )}
          {!draft.advanced && (
            <>
              <p className="dlf-label" style={{ marginTop: 12 }}>
                Pode
              </p>
              <div className="dlf-inline">
                {(Object.keys(KIND_LABELS) as Kind[]).map((kind) => (
                  <label key={kind} className="dlf-choice">
                    <input type="checkbox" checked={draft.kinds.includes(kind)} onChange={() => set({ kinds: toggle(draft.kinds, kind) })} />
                    <span>{KIND_LABELS[kind]}</span>
                  </label>
                ))}
              </div>
              <p className="dlf-muted">Sem nenhum marcado, pode tudo nas áreas escolhidas. As regras e aprovações da empresa continuam valendo.</p>
            </>
          )}
        </fieldset>
      )}

      <Field label="Jeito de trabalhar" htmlFor={`${ids}-persona`} hint="Tom, prioridades, como responde.">
        <textarea id={`${ids}-persona`} className="dlf-textarea" rows={3} maxLength={2000} value={draft.persona} onChange={(e) => set({ persona: e.target.value })} />
      </Field>
      <Field label="Nunca faça" htmlFor={`${ids}-restricoes`} hint="Uma restrição por linha.">
        <textarea
          id={`${ids}-restricoes`}
          className="dlf-textarea"
          rows={3}
          placeholder={'Ex.: Nunca prometa prazo de entrega.\nNunca envie boleto pelo WhatsApp.'}
          value={draft.restrictions}
          onChange={(e) => set({ restrictions: e.target.value })}
        />
      </Field>

      {!chief && (
        <fieldset className="dlf-field" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="dlf-label">Limites (opcional)</legend>
          <p className="dlf-muted">Freios para um operador que trabalha sozinho. Em branco, valem só os limites da empresa.</p>
          <div className="dlf-row">
            {(
              [
                ['actionsPerRun', 'Ações por vez', 'Alterações (não consultas) cada vez que é acionado.', '1'],
                ['callsPerMinute', 'Chamadas à IA por minuto', 'Somando todas as conversas.', '1'],
                ['dailyCost', 'Custo máximo em 24 horas', 'Na moeda da tabela de preços.', '0.01'],
              ] as const
            ).map(([key, label, hint, step]) => (
              <Field key={key} label={label} hint={hint} htmlFor={`${ids}-${key}`}>
                <input
                  id={`${ids}-${key}`}
                  className="dlf-input"
                  type="number"
                  inputMode="decimal"
                  min={step}
                  step={step}
                  value={draft.limits[key]}
                  onChange={(e) => set({ limits: { ...draft.limits, [key]: e.target.value } })}
                />
              </Field>
            ))}
          </div>
        </fieldset>
      )}

      {noAreas && <Notice>Escolha pelo menos uma área: sem ela o operador não tem nenhuma ação para usar.</Notice>}
      <div className="dlf-actions">
        <Button type="submit" variant="primary" loading={saving} disabled={!draft.name.trim() || !draft.role.trim() || noAreas}>
          {draft.id ? 'Salvar operador' : 'Criar operador'}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}
