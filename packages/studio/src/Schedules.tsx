import { useId, useState } from 'react';
import { useResource, useStudio, type Schedule } from './api.js';
import { Badge, Button, Empty, Field, formatDateTime, Loading, Notice, Section } from './ui.js';

type Frequency = 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'hours' | 'custom';
const WEEKDAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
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

/** A agenda em português, para a lista. */
export function describeCron(cron: string) {
  const w = fromCron(cron);
  const [hh, mm] = w.time.split(':');
  const at = `às ${Number(hh)}h${mm === '00' ? '' : mm}`;
  switch (w.frequency) {
    case 'daily':
      return `Todo dia ${at}`;
    case 'weekdays':
      return `Dias úteis ${at}`;
    case 'weekly':
      return `Toda ${WEEKDAYS[w.weekday]}${w.weekday === 0 || w.weekday === 6 ? '' : '-feira'} ${at}`.replace('Toda domingo', 'Todo domingo').replace('Toda sábado', 'Todo sábado');
    case 'monthly':
      return `Todo dia ${w.day} do mês ${at}`;
    case 'hours':
      return w.hours === 1 ? 'De hora em hora' : `A cada ${w.hours} horas`;
    default:
      return `Agenda personalizada (${cron})`;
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
  const { client, locale } = useStudio();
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
      draft.originalId ? 'Agenda atualizada.' : 'Agenda criada.',
    );
    if (ok) setDraft(null);
  }

  const list = settings.data?.schedules ?? [];
  const next = (id: string) => upcoming.data?.find((u) => u.id === id)?.nextRunAt ?? null;
  const w = draft?.when;
  const setWhen = (change: Partial<When>) => draft && setDraft({ ...draft, when: { ...draft.when, ...change } });

  return (
    <Section
      title="Agenda"
      description="Tarefas que o assistente ou um operador faz sozinho, no horário (de Brasília). Seguem as mesmas regras: o que pede aprovação espera na caixa."
      actions={
        !draft && (
          <Button
            onClick={() => setDraft({ originalId: null, description: '', instruction: '', operator: '', enabled: true, report: false, when: { frequency: 'weekdays', time: '08:00', weekday: 1, day: 1, hours: 2, cron: '0 8 * * 1-5' } })}
            disabled={!!saving}
          >
            Nova tarefa agendada
          </Button>
        )
      }
    >
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {settings.error && <Notice tone="error">{settings.error}</Notice>}
      {settings.loading && !settings.data && <Loading />}
      {settings.data && !list.length && !draft && <Empty title="Nada agendado">Ex.: todo dia útil às 8h, revisar os chamados parados há mais de 48 horas e avisar os responsáveis.</Empty>}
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
                      {describeCron(a.cron)}
                      {operatorName(a.operator) ? ` · ${operatorName(a.operator)}` : ''}
                      {a.report ? ' · vira relatório' : ''}
                      {at && (
                        <>
                          {' · próxima: '}
                          <time dateTime={at}>{formatDateTime(at, locale)}</time>
                        </>
                      )}
                    </p>
                  </div>
                  <div className="dlf-actions">
                    {a.enabled === false ? <Badge>Pausada</Badge> : <Badge tone="success">Ativa</Badge>}
                    <Button
                      variant="ghost"
                      loading={saving === `toggle:${a.id}`}
                      disabled={!!saving}
                      onClick={() => write((all) => all.map((x) => (x.id === a.id ? { ...x, enabled: x.enabled === false } : x)), `toggle:${a.id}`, a.enabled === false ? 'Agenda ativada.' : 'Agenda pausada.')}
                    >
                      {a.enabled === false ? 'Ativar' : 'Pausar'}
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
                      Editar
                    </Button>
                    <Button
                      variant="ghost"
                      loading={saving === `remove:${a.id}`}
                      disabled={!!saving}
                      onClick={() => {
                        if (window.confirm(`Excluir a tarefa agendada “${a.description ?? a.id}”?`)) void write((all) => all.filter((x) => x.id !== a.id), `remove:${a.id}`, 'Tarefa agendada excluída.');
                      }}
                    >
                      Excluir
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
          aria-label={draft.originalId ? 'Editar tarefa agendada' : 'Nova tarefa agendada'}
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="dlf-row">
            <Field label="Nome" htmlFor={`${ids}-nome`} hint="Para achar na lista.">
              <input id={`${ids}-nome`} className="dlf-input" maxLength={200} autoComplete="off" placeholder="Ex.: Chamados parados…" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            </Field>
            <Field label="Quem faz" htmlFor={`${ids}-quem`}>
              <select id={`${ids}-quem`} className="dlf-select" value={draft.operator} onChange={(e) => setDraft({ ...draft, operator: e.target.value })}>
                <option value="">O assistente decide</option>
                {team.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name} ({o.role})
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="dlf-row">
            <Field label="Quando" htmlFor={`${ids}-freq`}>
              <select id={`${ids}-freq`} className="dlf-select" value={w.frequency} onChange={(e) => setWhen({ frequency: e.target.value as Frequency })}>
                <option value="daily">Todo dia</option>
                <option value="weekdays">Dias úteis (segunda a sexta)</option>
                <option value="weekly">Uma vez por semana</option>
                <option value="monthly">Uma vez por mês</option>
                <option value="hours">A cada algumas horas</option>
                <option value="custom">Personalizado (cron)</option>
              </select>
            </Field>
            {w.frequency === 'weekly' && (
              <Field label="Dia da semana" htmlFor={`${ids}-semana`}>
                <select id={`${ids}-semana`} className="dlf-select" value={w.weekday} onChange={(e) => setWhen({ weekday: Number(e.target.value) })}>
                  {WEEKDAYS.map((d, i) => (
                    <option key={d} value={i}>
                      {d}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {w.frequency === 'monthly' && (
              <Field label="Dia do mês" htmlFor={`${ids}-dia`} hint="Meses sem esse dia ficam de fora (ex.: 31).">
                <input id={`${ids}-dia`} className="dlf-input" type="number" min={1} max={31} value={w.day} onChange={(e) => setWhen({ day: Math.min(31, Math.max(1, Number(e.target.value) || 1)) })} />
              </Field>
            )}
            {w.frequency === 'hours' && (
              <Field label="Intervalo" htmlFor={`${ids}-horas`}>
                <select id={`${ids}-horas`} className="dlf-select" value={w.hours} onChange={(e) => setWhen({ hours: Number(e.target.value) })}>
                  {HOUR_STEPS.map((h) => (
                    <option key={h} value={h}>
                      {h === 1 ? 'De hora em hora' : `A cada ${h} horas`}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {w.frequency !== 'hours' && w.frequency !== 'custom' && (
              <Field label="Horário" htmlFor={`${ids}-hora`}>
                <input id={`${ids}-hora`} className="dlf-input" type="time" required value={w.time} onChange={(e) => setWhen({ time: e.target.value || '08:00' })} />
              </Field>
            )}
            {w.frequency === 'custom' && (
              <Field label="Cron" htmlFor={`${ids}-cron`} hint="minuto hora dia mês dia-da-semana. Ex.: 30 9 * * 1,3 (segunda e quarta às 9h30).">
                <input id={`${ids}-cron`} className="dlf-input" required autoComplete="off" spellCheck={false} value={w.cron} onChange={(e) => setWhen({ cron: e.target.value })} />
              </Field>
            )}
          </div>
          <Field label="O que fazer" htmlFor={`${ids}-instr`} hint="Escreva como pediria a alguém da equipe, com o critério e o que fazer com o resultado.">
            <textarea
              id={`${ids}-instr`}
              className="dlf-textarea"
              rows={4}
              required
              minLength={5}
              maxLength={2000}
              placeholder="Ex.: Liste os chamados sem resposta há mais de 48 horas e anote em cada um que está atrasado…"
              value={draft.instruction}
              onChange={(e) => setDraft({ ...draft, instruction: e.target.value })}
            />
          </Field>
          <label className="dlf-choice">
            <input type="checkbox" checked={draft.report} onChange={(e) => setDraft({ ...draft, report: e.target.checked })} />
            <span>Guardar o resultado como relatório (aba Relatórios)</span>
          </label>
          <label className="dlf-choice">
            <input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
            <span>Ativa</span>
          </label>
          <div className="dlf-actions">
            <Button type="submit" variant="primary" loading={saving === 'form'} disabled={draft.instruction.trim().length < 5 || (w.frequency === 'custom' && !w.cron.trim())}>
              {draft.originalId ? 'Salvar agenda' : 'Criar agenda'}
            </Button>
            <Button variant="ghost" onClick={() => setDraft(null)}>
              Cancelar
            </Button>
          </div>
        </form>
      )}
    </Section>
  );
}
