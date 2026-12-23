import { useId, useState } from 'react';
import { useLive, useResource, useStudio, type BoardTask, type TaskAssignee, type TaskDraft, type TaskStatus, type Text } from './api.js';
import { Badge, Button, Empty, Field, formatDateTime, Loading, Notice, Section } from './ui.js';

const GROUPS: Array<{ status: TaskStatus; title: Text; hint: Text }> = [
  { status: 'waiting', title: ['Waiting for a person', 'Esperando uma pessoa'], hint: ['The operator stopped and needs someone: read the latest note, then hand it back or finish it.', 'O operador parou e precisa de alguém: leia o último relato e devolva ou conclua.'] },
  { status: 'doing', title: ['Operator working now', 'Operador trabalhando agora'], hint: ['', ''] },
  { status: 'open', title: ['Open', 'Abertas'], hint: ['', ''] },
];
const STATUS_LABEL: Record<TaskStatus, Text> = { open: ['Open', 'Aberta'], doing: ['In progress', 'Em andamento'], waiting: ['Waiting for a person', 'Esperando uma pessoa'], done: ['Done', 'Concluída'], cancelled: ['Cancelled', 'Cancelada'] };
const closed = (t: BoardTask) => t.status === 'done' || t.status === 'cancelled';

interface Draft {
  id?: string;
  version?: number;
  title: string;
  description: string;
  parentId: string;
  /** `''`, `operator:<id>` ou `user`. */
  who: string;
  person: string;
  /** `aaaa-mm-ddThh:mm` no fuso de quem edita, ou vazio. */
  due: string;
  status: Exclude<TaskStatus, 'doing'> | '';
  note: string;
}

const localInput = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const whoOf = (a: TaskAssignee | null) => (!a ? '' : a.type === 'operator' ? `operator:${a.id}` : 'user');

/**
 * Quadro de tarefas e missões da equipe. Tarefa com um operador como
 * responsável é trabalhada por ele sozinho; quando ele precisa de alguém,
 * volta para cá como "Esperando uma pessoa".
 */
export function TaskBoard() {
  const { client, locale, tr } = useStudio();
  const ids = useId();
  const tasks = useResource(() => client.board(), [client]);
  useLive('board.changed', tasks.reload);
  const operators = useResource(() => client.operators(), [client]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const all = tasks.data ?? [];
  const byId = new Map(all.map((t) => [t.id, t]));
  const children = (id: string) => all.filter((t) => t.parentId === id);
  const now = Date.now();
  const late = (t: BoardTask) => !!t.dueAt && !closed(t) && Date.parse(t.dueAt) < now;
  const operatorName = (id: string) => operators.data?.find((o) => o.id === id)?.name ?? id;
  const assigneeLabel = (a: TaskAssignee | null) => (!a ? tr('Unassigned', 'Sem responsável') : a.type === 'operator' ? tr(`Operator ${operatorName(a.id)}`, `Operador ${operatorName(a.id)}`) : (a.label ?? a.id));
  const noteBy = (by: string) => operators.data?.find((o) => o.id === by)?.name ?? by;
  const missions = all.filter((t) => !t.parentId && !closed(t) && t.id !== draft?.id);
  const editing = draft?.id ? byId.get(draft.id) : undefined;

  async function run(key: string, action: () => Promise<unknown>, done: string) {
    setBusy(key);
    setMessage(null);
    try {
      await action();
      setMessage({ tone: 'success', text: done });
      await tasks.reload();
      return true;
    } catch (e) {
      setMessage({ tone: 'error', text: e instanceof Error ? e.message : String(e) });
      // Outra pessoa ou o operador mexeu: recarrega para mostrar o que está valendo.
      await tasks.reload();
      return false;
    } finally {
      setBusy(null);
    }
  }

  const toDraft = (t: BoardTask): Draft => ({
    id: t.id,
    version: t.version,
    title: t.title,
    description: t.description ?? '',
    parentId: t.parentId ?? '',
    who: whoOf(t.assignee),
    person: t.assignee?.type === 'user' ? (t.assignee.label ?? t.assignee.id) : '',
    due: localInput(t.dueAt),
    status: t.status === 'doing' ? '' : t.status,
    note: '',
  });

  async function save() {
    if (!draft) return;
    const assignee: TaskAssignee | null = draft.who.startsWith('operator:')
      ? { type: 'operator', id: draft.who.slice('operator:'.length) }
      : draft.who === 'user' && draft.person.trim()
        ? { type: 'user', id: draft.person.trim(), label: draft.person.trim() }
        : null;
    const before = editing;
    const body: TaskDraft = {
      ...(draft.id ? { id: draft.id, version: draft.version! } : {}),
      title: draft.title.trim(),
      description: draft.description.trim(),
      ...(draft.id ? {} : { parentId: draft.parentId || null }),
      dueAt: draft.due ? new Date(draft.due).toISOString() : null,
      ...(draft.note.trim() ? { note: draft.note.trim() } : {}),
      // Só manda o que mudou: mudar responsável ou situação devolve a tarefa ao operador.
      ...(!before || whoOf(before.assignee) !== draft.who || (draft.who === 'user' && (before.assignee?.label ?? before.assignee?.id) !== draft.person.trim()) ? { assignee } : {}),
      ...(draft.status && draft.status !== before?.status ? { status: draft.status } : {}),
    };
    const toOperator = assignee?.type === 'operator' && (body.assignee !== undefined || body.status === 'open');
    const done = toOperator ? tr(`Task assigned to ${operatorName(assignee!.id)}. The next run starts in a moment.`, `Tarefa com ${operatorName(assignee!.id)}. A próxima rodada começa em instantes.`) : draft.id ? tr('Task saved.', 'Tarefa salva.') : tr('Task created.', 'Tarefa criada.');
    if (await run('form', () => client.saveTask(body), done)) setDraft(null);
  }

  const finish = (t: BoardTask) => run(t.id, () => client.saveTask({ id: t.id, version: t.version, status: 'done' }), tr(`“${t.title}” done.`, `“${t.title}” concluída.`));

  const row = (t: BoardTask) => {
    const subs = children(t.id);
    const parent = t.parentId ? byId.get(t.parentId) : undefined;
    const last = t.notes.at(-1);
    return (
      <li key={t.id} className="dlf-item">
        <div className="dlf-item-row">
          <div style={{ minWidth: 0 }}>
            <p className="dlf-item-title">
              {subs.length > 0 && <Badge tone="accent">{tr('Mission', 'Missão')}</Badge>} {t.title}
            </p>
            <p className="dlf-item-meta">
              {assigneeLabel(t.assignee)}
              {t.dueAt ? tr(` · due ${formatDateTime(t.dueAt, locale)}`, ` · prazo ${formatDateTime(t.dueAt, locale)}`) : ''}
              {parent ? tr(` · part of mission “${parent.title}”`, ` · da missão “${parent.title}”`) : ''}
              {subs.length > 0 ? tr(` · ${subs.filter((s) => s.status === 'done').length} of ${subs.length} subtasks done`, ` · ${subs.filter((s) => s.status === 'done').length} de ${subs.length} subtarefas concluídas`) : ''}
              {t.status === 'open' && t.nextCheckAt && Date.parse(t.nextCheckAt) > now ? tr(` · the operator returns ${formatDateTime(t.nextCheckAt, locale)}`, ` · o operador volta ${formatDateTime(t.nextCheckAt, locale)}`) : ''}
            </p>
            {t.checkpoint && <p className="dlf-item-meta">{tr('Stopped at:', 'Parou em:')} {t.checkpoint}</p>}
            {last && (
              <p className="dlf-measure" style={{ margin: '0.25rem 0', whiteSpace: 'pre-line' }}>
                <strong>{noteBy(last.by)}:</strong> {last.text}
              </p>
            )}
          </div>
          <div className="dlf-actions">
            {late(t) && <Badge tone="danger">{tr('Late', 'Atrasada')}</Badge>}
            {!closed(t) && t.status !== 'doing' && (
              <Button variant="ghost" loading={busy === t.id} disabled={!!busy} onClick={() => void finish(t)}>
                {tr('Finish', 'Concluir')}
              </Button>
            )}
            <Button variant="ghost" disabled={!!busy} onClick={() => setDraft(toDraft(t))}>
              {tr('Open', 'Abrir')}
            </Button>
          </div>
        </div>
      </li>
    );
  };

  const open = all.filter((t) => !closed(t));
  const finished = all.filter(closed);

  return (
    <Section
      title={tr('Task board', 'Quadro de tarefas')}
      description={tr('The team\'s missions and tasks. When an operator is assigned, the work moves on its own: the operator reports what it did and hands it back to a person when needed.', 'Missões e tarefas da equipe. Com um operador como responsável, o trabalho segue sozinho: o operador relata o que fez e devolve para uma pessoa quando precisa.')}
      actions={
        !draft && (
          <Button onClick={() => setDraft({ title: '', description: '', parentId: '', who: '', person: '', due: '', status: '', note: '' })} disabled={!!busy}>
            {tr('New task', 'Nova tarefa')}
          </Button>
        )
      }
    >
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {tasks.error && <Notice tone="error">{tasks.error}</Notice>}
      {tasks.loading && !tasks.data && <Loading />}

      {draft && (
        <form
          className="dlf-form"
          aria-label={draft.id ? tr('Edit task', 'Editar tarefa') : tr('New task', 'Nova tarefa')}
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {editing?.status === 'doing' && <Notice>{tr('The operator is working on this task now. Changing the assignee or the status interrupts the next run.', 'O operador está trabalhando nesta tarefa agora. Mudar o responsável ou a situação interrompe a próxima rodada.')}</Notice>}
          <Field label={tr('Title', 'Título')} htmlFor={`${ids}-titulo`}>
            <input id={`${ids}-titulo`} className="dlf-input" required minLength={3} maxLength={200} autoComplete="off" placeholder={tr('E.g. Follow up on overdue November invoices', 'Ex.: Cobrar faturas vencidas de novembro')} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
          </Field>
          <Field label={tr('What to do', 'O que fazer')} htmlFor={`${ids}-descricao`} hint={tr('Include how to tell it is finished. The operator reads this on every run.', 'Inclua como saber que terminou. O operador lê isto a cada rodada.')}>
            <textarea id={`${ids}-descricao`} className="dlf-textarea" rows={4} maxLength={4000} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
          </Field>
          <div className="dlf-row">
            <Field label={tr('Assignee', 'Responsável')} htmlFor={`${ids}-quem`}>
              <select id={`${ids}-quem`} className="dlf-select" value={draft.who} onChange={(e) => setDraft({ ...draft, who: e.target.value })}>
                <option value="">{tr('Nobody yet', 'Ninguém ainda')}</option>
                <option value="user">{tr('Someone on the team', 'Uma pessoa da equipe')}</option>
                {(operators.data ?? [])
                  .filter((o) => (o.status === 'active' && o.id !== 'chefe') || draft.who === `operator:${o.id}`)
                  .map((o) => (
                    <option key={o.id} value={`operator:${o.id}`}>
                      {tr('Operator', 'Operador')} {o.name}
                    </option>
                  ))}
              </select>
            </Field>
            {draft.who === 'user' && (
              <Field label={tr('Who', 'Quem')} htmlFor={`${ids}-pessoa`} hint={tr('How the person signs in to the system (e.g. their email).', 'Como a pessoa entra no sistema (ex.: o e-mail).')}>
                <input id={`${ids}-pessoa`} className="dlf-input" required maxLength={120} autoComplete="off" value={draft.person} onChange={(e) => setDraft({ ...draft, person: e.target.value })} />
              </Field>
            )}
            <Field label={tr('Due date (optional)', 'Prazo (opcional)')} htmlFor={`${ids}-prazo`}>
              <input id={`${ids}-prazo`} className="dlf-input" type="datetime-local" value={draft.due} onChange={(e) => setDraft({ ...draft, due: e.target.value })} />
            </Field>
          </div>
          <div className="dlf-row">
            {!draft.id && (
              <Field label={tr('Part of a mission (optional)', 'Parte de uma missão (opcional)')} htmlFor={`${ids}-missao`}>
                <select id={`${ids}-missao`} className="dlf-select" value={draft.parentId} onChange={(e) => setDraft({ ...draft, parentId: e.target.value })}>
                  <option value="">{tr('No, it stands alone', 'Não, é independente')}</option>
                  {missions.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.title}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {draft.id && (
              <Field label={tr('Status', 'Situação')} htmlFor={`${ids}-situacao`}>
                <select id={`${ids}-situacao`} className="dlf-select" value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value as Draft['status'] })}>
                  {editing?.status === 'doing' && <option value="">{tr('In progress', 'Em andamento')}</option>}
                  {(['open', 'waiting', 'done', 'cancelled'] as const).map((s) => (
                    <option key={s} value={s}>
                      {s === 'open' && draft.who.startsWith('operator:') ? tr('Open (the operator continues)', 'Aberta (operador continua)') : tr(...STATUS_LABEL[s])}
                    </option>
                  ))}
                </select>
              </Field>
            )}
          </div>
          <Field label={draft.id ? tr('Note or guidance (optional)', 'Relato ou orientação (opcional)') : tr('First note (optional)', 'Primeiro relato (opcional)')} htmlFor={`${ids}-relato`} hint={tr('Kept in the task history; the operator reads it before continuing.', 'Fica no histórico da tarefa; o operador lê antes de continuar.')}>
            <textarea id={`${ids}-relato`} className="dlf-textarea" rows={2} maxLength={2000} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
          </Field>
          {editing && (editing.checkpoint || editing.notes.length > 0) && (
            <div>
              <h3 className="dlf-h3">{tr('History', 'Histórico')}</h3>
              {editing.checkpoint && <p className="dlf-item-meta">{tr('Resume from:', 'Ponto de retomada:')} {editing.checkpoint}</p>}
              <ol className="dlf-list" style={{ listStyle: 'none', padding: 0 }}>
                {editing.notes
                  .slice(-10)
                  .reverse()
                  .map((n, i) => (
                    <li key={`${n.at}-${i}`} className="dlf-item-meta">
                      <time dateTime={n.at}>{formatDateTime(n.at, locale)}</time> · <strong>{noteBy(n.by)}</strong>: {n.text}
                    </li>
                  ))}
              </ol>
            </div>
          )}
          <div className="dlf-actions">
            <Button type="submit" variant="primary" loading={busy === 'form'} disabled={draft.title.trim().length < 3 || (draft.who === 'user' && !draft.person.trim())}>
              {tr('Save', 'Salvar')}
            </Button>
            <Button variant="ghost" onClick={() => setDraft(null)}>
              {tr('Cancel', 'Cancelar')}
            </Button>
          </div>
        </form>
      )}

      {tasks.data && !open.length && (
        <Empty title={tr('No open tasks', 'Nenhuma tarefa em aberto')}>{tr('Create a task and assign it to an operator, or ask the assistant: “set up a mission to close the month by the 30th”.', 'Crie uma tarefa e passe para um operador, ou peça ao assistente: “monte uma missão para fechar o mês até dia 30”.')}</Empty>
      )}
      {GROUPS.map((g) => {
        const list = open.filter((t) => t.status === g.status);
        if (!list.length) return null;
        return (
          <div key={g.status}>
            <h3 className="dlf-h3" style={{ marginBottom: '0.25rem' }}>
              {tr(...g.title)} ({list.length})
            </h3>
            {g.hint[0] && <p className="dlf-item-meta" style={{ marginBottom: '0.5rem' }}>{tr(...g.hint)}</p>}
            <ul className="dlf-list">{list.map(row)}</ul>
          </div>
        );
      })}
      {finished.length > 0 && (
        <details>
          <summary className="dlf-h3">{tr('Closed (', 'Fechadas (')}{finished.length})</summary>
          <ul className="dlf-list">
            {finished.slice(0, 50).map((t) => (
              <li key={t.id} className="dlf-item">
                <p className="dlf-item-title">{t.title}</p>
                <p className="dlf-item-meta">
                  {tr(...STATUS_LABEL[t.status])} · {assigneeLabel(t.assignee)} · <time dateTime={t.updatedAt}>{formatDateTime(t.updatedAt, locale)}</time>
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </Section>
  );
}
