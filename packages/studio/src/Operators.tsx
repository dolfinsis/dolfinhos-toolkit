import { AVATAR_COLORS, HEAD_SHAPES, type AvatarSpec, type HeadShape } from '@dolfinhos/avatar';
import { OperatorHead } from '@dolfinhos/avatar/react';
import { useId, useMemo, useState } from 'react';
import { useResource, useStudio, type Kind, type Operator, type OperatorDraft, type OperatorSelector, type OperatorStatus } from './api.js';
import { Badge, Button, Field, formatDateTime, Loading, Notice, Section } from './ui.js';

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

/** A equipe de operadores da empresa: quem é cada um, o que pode fazer e o que nunca faz. */
export function OperatorsTeam() {
  const { client, locale } = useStudio();
  const operators = useResource(() => client.operators(), [client]);
  const capabilities = useResource(() => client.capabilities(), [client]);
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
    </div>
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
