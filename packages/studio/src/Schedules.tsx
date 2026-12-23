import { useId, useState } from 'react';
import { browserLocale, translator, useResource, useStudio, type Schedule, type Text } from './api.js';
import { Badge, Button, Empty, Field, formatDateTime, Loading, Notice, Section } from './ui.js';

type Frequency = 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'hours' | 'custom';
const WEEKDAYS: Text[] = [
  ['Sunday', 'domingo'],
  ['Monday', 'segunda'],
  ['Tuesday', 'terça'],
  ['Wednesday', 'quarta'],
  ['Thursday', 'quinta'],
  ['Friday', 'sexta'],
  ['Saturday', 'sábado'],
];
const HOUR_STEPS = [1, 2, 3, 4, 6, 8, 12];

interface When {
  frequency: Frequency;
  /** `HH:MM`. */
  time: string;
  weekday: number;
  day: number;
  hours: number;
  cron: string;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Monta o cron a partir das escolhas da tela. */
function toCron(w: When) {
  const [h, m] = w.time.split(':').map(Number) as [number, number];
  switch (w.frequency) {
    case 'daily':
      return `${m} ${h} * * *`;
    case 'weekdays':
      return `${m} ${h} * * 1-5`;
    case 'weekly':
      return `${m} ${h} * * ${w.weekday}`;
    case 'monthly':
      return `${m} ${h} ${w.day} * *`;
    case 'hours':
      return w.hours === 1 ? '0 * * * *' : `0 */${w.hours} * * *`;
    default:
      return w.cron.trim();
  }
}

/** Lê um cron de volta para as escolhas da tela (o que não couber vira "personalizado"). */
function fromCron(cron: string): When {
  const base: When = { frequency: 'custom', time: '08:00', weekday: 1, day: 1, hours: 2, cron };
  const hourly = cron.match(/^0 (\*|\*\/(\d+)) \* \* \*$/);
  if (hourly) return { ...base, frequency: 'hours', hours: hourly[2] ? Number(hourly[2]) : 1 };
  const m = cron.match(/^(\d{1,2}) (\d{1,2}) (\*|\d{1,2}) \* (\*|1-5|[0-6])$/);
  if (!m) return base;
  const time = `${pad(Number(m[2]))}:${pad(Number(m[1]))}`;
  if (m[3] !== '*' && m[4] === '*') return { ...base, frequency: 'monthly', time, day: Number(m[3]) };
  if (m[3] !== '*') return base;
  if (m[4] === '*') return { ...base, frequency: 'daily', time };
  if (m[4] === '1-5') return { ...base, frequency: 'weekdays', time };
  return { ...base, frequency: 'weekly', time, weekday: Number(m[4]) };
}

/** A agenda em uma frase, para a lista. */
export function describeCron(cron: string, locale = browserLocale()) {
  const tr = translator(locale);
  const w = fromCron(cron);
  const [hh, mm] = w.time.split(':');
  const at = tr(`at ${w.time}`, `às ${Number(hh)}h${mm === '00' ? '' : mm}`);
  switch (w.frequency) {
    case 'daily':
      return tr(`Every day ${at}`, `Todo dia ${at}`);
    case 'weekdays':
      return tr(`Weekdays ${at}`, `Dias úteis ${at}`);
    case 'weekly': {
      const [en, pt] = WEEKDAYS[w.weekday]!;
      const weekend = w.weekday === 0 || w.weekday === 6;
      return tr(`Every ${en} ${at}`, `${weekend ? 'Todo' : 'Toda'} ${pt}${weekend ? '' : '-feira'} ${at}`);
    }
    case 'monthly':
      return tr(`Day ${w.day} of every month ${at}`, `Todo dia ${w.day} do mês ${at}`);
    case 'hours':
      return w.hours === 1 ? tr('Every hour', 'De hora em hora') : tr(`Every ${w.hours} hours`, `A cada ${w.hours} horas`);
    default:
      return tr(`Custom schedule (${cron})`, `Agenda personalizada (${cron})`);
  }
}

const idFrom = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 50) || 'agenda';

interface Draft {
  originalId: string | null;
  description: string;
  instruction: string;
  operator: string;
  enabled: boolean;
  report: boolean;
  when: When;
  timeZone?: string;
}

/**
 * Agenda: tarefas que o assistente ou um operador faz sozinho, no horário.
 * Rodam como serviço e com as mesmas regras: o que pede aprovação vai para a caixa.
 */
export function SchedulesEditor() {
  const { client, locale, tr } = useStudio();
  const ids = useId();
  const settings = useResource(() => client.settings(), [client]);
  const upcoming = useResource(() => client.schedules(), [client]);
  const operators = useResource(() => client.operators(), [client]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const team = (operators.data ?? []).filter((o) => o.status === 'active' && o.id !== 'chefe');
  const operatorName = (id?: string) => (id ? (operators.data?.find((o) => o.id === id)?.name ?? id) : null);

  async function write(change: (list: Schedule[]) => Schedule[], key: string, done: string) {
    setSaving(key);
    setMessage(null);
    try {
      // Parte da versão mais nova (as regras e automações podem ter mudado em outra tela).
      const fresh = await client.settings();
      const saved = await client.saveSettings({ ...fresh, schedules: change(fresh.schedules ?? []) });
      settings.setData(saved);
      setMessage({ tone: 'success', text: done });
      void upcoming.reload();
      return true;
    } catch (e) {
      setMessage({ tone: 'error', text: e instanceof Error ? e.message : String(e) });
      return false;
    } finally {
      setSaving(null);
    }
  }

  async function submit() {
    if (!draft) return;
    const taken = new Set((settings.data?.schedules ?? []).map((a) => a.id).filter((id) => id !== draft.originalId));
    const base = idFrom(draft.description || draft.instruction);
    let id = draft.originalId ?? base;
    for (let n = 2; taken.has(id); n++) id = `${base.slice(0, 46)}-${n}`;
    const schedule: Schedule = {
      id,
      cron: toCron(draft.when),
      instruction: draft.instruction.trim(),
      enabled: draft.enabled,
      ...(draft.report ? { report: true } : {}),
      ...(draft.operator ? { operator: draft.operator } : {}),
      ...(draft.timeZone ? { timeZone: draft.timeZone } : {}),
      ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
    };
    const ok = await write(
      (list) => (draft.originalId ? list.map((a) => (a.id === draft.originalId ? schedule : a)) : [...list, schedule]),
      'form',
      draft.originalId ? tr('Schedule updated.', 'Agenda atualizada.') : tr('Schedule created.', 'Agenda criada.'),
    );
    if (ok) setDraft(null);
  }

  const list = settings.data?.schedules ?? [];
  const next = (id: string) => upcoming.data?.find((u) => u.id === id)?.nextRunAt ?? null;
  const w = draft?.when;
  const setWhen = (change: Partial<When>) => draft && setDraft({ ...draft, when: { ...draft.when, ...change } });

  return (
    <Section
      title={tr('Schedule', 'Agenda')}
      description={tr('Tasks the assistant or an operator does alone, on time (Brasília time). They follow the same rules: what needs approval waits in Approvals.', 'Tarefas que o assistente ou um operador faz sozinho, no horário (de Brasília). Seguem as mesmas regras: o que pede aprovação espera na caixa.')}
      actions={
        !draft && (
          <Button
            onClick={() => setDraft({ originalId: null, description: '', instruction: '', operator: '', enabled: true, report: false, when: { frequency: 'weekdays', time: '08:00', weekday: 1, day: 1, hours: 2, cron: '0 8 * * 1-5' } })}
            disabled={!!saving}
          >
            {tr('New scheduled task', 'Nova tarefa agendada')}
          </Button>
        )
      }
    >
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {settings.error && <Notice tone="error">{settings.error}</Notice>}
      {settings.loading && !settings.data && <Loading />}
      {settings.data && !list.length && !draft && <Empty title={tr('Nothing scheduled', 'Nada agendado')}>{tr('E.g. every weekday at 8:00, review tickets with no activity for more than 48 hours and tell the people in charge.', 'Ex.: todo dia útil às 8h, revisar os chamados parados há mais de 48 horas e avisar os responsáveis.')}</Empty>}
      {!!list.length && (
        <ul className="dlf-list">
          {list.map((a) => {
            const at = a.enabled === false ? null : next(a.id);
            return (
              <li key={a.id} className="dlf-item">
                <div className="dlf-item-row">
                  <div style={{ minWidth: 0 }}>
                    <p className="dlf-item-title">{a.description ?? a.instruction.slice(0, 80)}</p>
                    <p className="dlf-item-meta">
                      {describeCron(a.cron, locale)}
                      {operatorName(a.operator) ? ` · ${operatorName(a.operator)}` : ''}
                      {a.report ? tr(' · saved as a report', ' · vira relatório') : ''}
                      {at && (
                        <>
                          {tr(' · next: ', ' · próxima: ')}
                          <time dateTime={at}>{formatDateTime(at, locale)}</time>
                        </>
                      )}
                    </p>
                  </div>
                  <div className="dlf-actions">
                    {a.enabled === false ? <Badge>{tr('Paused', 'Pausada')}</Badge> : <Badge tone="success">{tr('Active', 'Ativa')}</Badge>}
                    <Button
                      variant="ghost"
                      loading={saving === `toggle:${a.id}`}
                      disabled={!!saving}
                      onClick={() => write((all) => all.map((x) => (x.id === a.id ? { ...x, enabled: x.enabled === false } : x)), `toggle:${a.id}`, a.enabled === false ? tr('Schedule activated.', 'Agenda ativada.') : tr('Schedule paused.', 'Agenda pausada.'))}
                    >
                      {a.enabled === false ? tr('Activate', 'Ativar') : tr('Pause', 'Pausar')}
                    </Button>
                    <Button
                      variant="ghost"
                      disabled={!!saving}
                      onClick={() =>
                        setDraft({
                          originalId: a.id,
                          description: a.description ?? '',
                          instruction: a.instruction,
                          operator: a.operator ?? '',
                          enabled: a.enabled !== false,
                          report: a.report === true,
                          when: fromCron(a.cron),
                          ...(a.timeZone ? { timeZone: a.timeZone } : {}),
                        })
                      }
                    >
                      {tr('Edit', 'Editar')}
                    </Button>
                    <Button
                      variant="ghost"
                      loading={saving === `remove:${a.id}`}
                      disabled={!!saving}
                      onClick={() => {
                        if (window.confirm(tr(`Delete the scheduled task “${a.description ?? a.id}”?`, `Excluir a tarefa agendada “${a.description ?? a.id}”?`))) void write((all) => all.filter((x) => x.id !== a.id), `remove:${a.id}`, tr('Scheduled task deleted.', 'Tarefa agendada excluída.'));
                      }}
                    >
                      {tr('Delete', 'Excluir')}
                    </Button>
                  </div>
                </div>
                <p className="dlf-item-meta dlf-measure">{a.instruction}</p>
              </li>
            );
          })}
        </ul>
      )}
      {draft && w && (
        <form
          className="dlf-form"
          aria-label={draft.originalId ? tr('Edit scheduled task', 'Editar tarefa agendada') : tr('New scheduled task', 'Nova tarefa agendada')}
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="dlf-row">
            <Field label={tr('Name', 'Nome')} htmlFor={`${ids}-nome`} hint={tr('To find it in the list.', 'Para achar na lista.')}>
              <input id={`${ids}-nome`} className="dlf-input" maxLength={200} autoComplete="off" placeholder={tr('E.g. Idle tickets…', 'Ex.: Chamados parados…')} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            </Field>
            <Field label={tr('Who does it', 'Quem faz')} htmlFor={`${ids}-quem`}>
              <select id={`${ids}-quem`} className="dlf-select" value={draft.operator} onChange={(e) => setDraft({ ...draft, operator: e.target.value })}>
                <option value="">{tr('The assistant decides', 'O assistente decide')}</option>
                {team.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name} ({o.role})
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="dlf-row">
            <Field label={tr('When', 'Quando')} htmlFor={`${ids}-freq`}>
              <select id={`${ids}-freq`} className="dlf-select" value={w.frequency} onChange={(e) => setWhen({ frequency: e.target.value as Frequency })}>
                <option value="daily">{tr('Every day', 'Todo dia')}</option>
                <option value="weekdays">{tr('Weekdays (Monday to Friday)', 'Dias úteis (segunda a sexta)')}</option>
                <option value="weekly">{tr('Once a week', 'Uma vez por semana')}</option>
                <option value="monthly">{tr('Once a month', 'Uma vez por mês')}</option>
                <option value="hours">{tr('Every few hours', 'A cada algumas horas')}</option>
                <option value="custom">{tr('Custom (cron)', 'Personalizado (cron)')}</option>
              </select>
            </Field>
            {w.frequency === 'weekly' && (
              <Field label={tr('Day of the week', 'Dia da semana')} htmlFor={`${ids}-semana`}>
                <select id={`${ids}-semana`} className="dlf-select" value={w.weekday} onChange={(e) => setWhen({ weekday: Number(e.target.value) })}>
                  {WEEKDAYS.map((d, i) => (
                    <option key={d[0]} value={i}>
                      {tr(...d)}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {w.frequency === 'monthly' && (
              <Field label={tr('Day of the month', 'Dia do mês')} htmlFor={`${ids}-dia`} hint={tr('Months without that day are skipped (e.g. 31).', 'Meses sem esse dia ficam de fora (ex.: 31).')}>
                <input id={`${ids}-dia`} className="dlf-input" type="number" min={1} max={31} value={w.day} onChange={(e) => setWhen({ day: Math.min(31, Math.max(1, Number(e.target.value) || 1)) })} />
              </Field>
            )}
            {w.frequency === 'hours' && (
              <Field label={tr('Interval', 'Intervalo')} htmlFor={`${ids}-horas`}>
                <select id={`${ids}-horas`} className="dlf-select" value={w.hours} onChange={(e) => setWhen({ hours: Number(e.target.value) })}>
                  {HOUR_STEPS.map((h) => (
                    <option key={h} value={h}>
                      {h === 1 ? tr('Every hour', 'De hora em hora') : tr(`Every ${h} hours`, `A cada ${h} horas`)}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {w.frequency !== 'hours' && w.frequency !== 'custom' && (
              <Field label={tr('Time', 'Horário')} htmlFor={`${ids}-hora`}>
                <input id={`${ids}-hora`} className="dlf-input" type="time" required value={w.time} onChange={(e) => setWhen({ time: e.target.value || '08:00' })} />
              </Field>
            )}
            {w.frequency === 'custom' && (
              <Field label="Cron" htmlFor={`${ids}-cron`} hint={tr('minute hour day month day-of-week. E.g. 30 9 * * 1,3 (Monday and Wednesday at 9:30).', 'minuto hora dia mês dia-da-semana. Ex.: 30 9 * * 1,3 (segunda e quarta às 9h30).')}>
                <input id={`${ids}-cron`} className="dlf-input" required autoComplete="off" spellCheck={false} value={w.cron} onChange={(e) => setWhen({ cron: e.target.value })} />
              </Field>
            )}
          </div>
          <Field label={tr('What to do', 'O que fazer')} htmlFor={`${ids}-instr`} hint={tr('Write it as you would ask someone on the team, with the criteria and what to do with the result.', 'Escreva como pediria a alguém da equipe, com o critério e o que fazer com o resultado.')}>
            <textarea
              id={`${ids}-instr`}
              className="dlf-textarea"
              rows={4}
              required
              minLength={5}
              maxLength={2000}
              placeholder={tr('E.g. List the tickets with no reply for more than 48 hours and add a note to each one saying it is late…', 'Ex.: Liste os chamados sem resposta há mais de 48 horas e anote em cada um que está atrasado…')}
              value={draft.instruction}
              onChange={(e) => setDraft({ ...draft, instruction: e.target.value })}
            />
          </Field>
          <label className="dlf-choice">
            <input type="checkbox" checked={draft.report} onChange={(e) => setDraft({ ...draft, report: e.target.checked })} />
            <span>{tr('Keep the result as a report (Reports tab)', 'Guardar o resultado como relatório (aba Relatórios)')}</span>
          </label>
          <label className="dlf-choice">
            <input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
            <span>{tr('Active', 'Ativa')}</span>
          </label>
          <div className="dlf-actions">
            <Button type="submit" variant="primary" loading={saving === 'form'} disabled={draft.instruction.trim().length < 5 || (w.frequency === 'custom' && !w.cron.trim())}>
              {draft.originalId ? tr('Save schedule', 'Salvar agenda') : tr('Create schedule', 'Criar agenda')}
            </Button>
            <Button variant="ghost" onClick={() => setDraft(null)}>
              {tr('Cancel', 'Cancelar')}
            </Button>
          </div>
        </form>
      )}
    </Section>
  );
}
