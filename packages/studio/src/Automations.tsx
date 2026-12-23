import { useId, useState } from 'react';
import { useResource, useStudio, type Automation, type EventInfo } from './api.js';
import { Badge, Button, Empty, Field, Loading, Notice, Section } from './ui.js';

const idFrom = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 50) || 'automacao';

interface Draft {
  originalId: string | null;
  description: string;
  event: string;
  instruction: string;
  enabled: boolean;
}

/**
 * Automações escritas pela empresa: "quando X acontecer, faça Y". Rodam como
 * o assistente, com as mesmas regras: o que pede aprovação vai para a caixa.
 */
export function AutomationsEditor() {
  const { client, tr } = useStudio();
  const ids = useId();
  const settings = useResource(() => client.settings(), [client]);
  const events = useResource(() => client.events(), [client]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const eventName = (name: string) => events.data?.find((e) => e.name === name)?.description ?? name;

  async function write(change: (list: Automation[]) => Automation[], key: string, done: string) {
    setSaving(key);
    setMessage(null);
    try {
      // Parte da versão mais nova (as regras podem ter mudado em outra tela).
      const fresh = await client.settings();
      const saved = await client.saveSettings({ ...fresh, automations: change(fresh.automations ?? []) });
      settings.setData(saved);
      setMessage({ tone: 'success', text: done });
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
    const taken = new Set((settings.data?.automations ?? []).map((a) => a.id).filter((id) => id !== draft.originalId));
    let id = draft.originalId ?? idFrom(draft.description || draft.instruction);
    for (let n = 2; taken.has(id); n++) id = `${idFrom(draft.description || draft.instruction).slice(0, 46)}-${n}`;
    const automation: Automation = {
      id,
      event: draft.event,
      instruction: draft.instruction.trim(),
      enabled: draft.enabled,
      ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
    };
    const ok = await write(
      (list) => (draft.originalId ? list.map((a) => (a.id === draft.originalId ? automation : a)) : [...list, automation]),
      'form',
      draft.originalId ? tr('Automation updated.', 'Automação atualizada.') : tr('Automation created. It runs the next time the event happens.', 'Automação criada. Ela roda na próxima vez que o evento acontecer.'),
    );
    if (ok) setDraft(null);
  }

  const list = settings.data?.automations ?? [];
  const firstEvent: EventInfo | undefined = events.data?.[0];

  return (
    <Section
      title={tr('Automations', 'Automações')}
      description={tr('When something happens, the assistant does what you write here. It follows the same rules: what needs approval waits in Approvals.', 'Quando algo acontecer, o assistente faz o que você escrever. Ele age com as mesmas regras: o que pede aprovação espera na caixa de aprovações.')}
      actions={
        !draft &&
        !!firstEvent && (
          <Button onClick={() => setDraft({ originalId: null, description: '', event: firstEvent.name, instruction: '', enabled: true })} disabled={!!saving}>
            {tr('New automation', 'Nova automação')}
          </Button>
        )
      }
    >
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {(settings.error || events.error) && <Notice tone="error">{settings.error ?? events.error}</Notice>}
      {(settings.loading || events.loading) && !settings.data && <Loading />}
      {events.data && !events.data.length && <Empty title={tr('The application declares no events', 'A aplicação não declarou eventos')}>{tr('Without events, there is nothing to trigger automations.', 'Sem eventos, não há quando disparar automações.')}</Empty>}
      {settings.data && !!events.data?.length && !list.length && !draft && (
        <Empty title={tr('No automations', 'Nenhuma automação')}>{tr('E.g. when a deal moves to Proposal, write down the deadline for sending it.', 'Ex.: quando um negócio entrar em Proposta, anotar o prazo de envio.')}</Empty>
      )}
      {!!list.length && (
        <ul className="dlf-list">
          {list.map((a) => (
            <li key={a.id} className="dlf-item">
              <div className="dlf-item-row">
                <div style={{ minWidth: 0 }}>
                  <p className="dlf-item-title">{a.description ?? a.instruction.slice(0, 80)}</p>
                  <p className="dlf-item-meta">{tr('When:', 'Quando:')} {eventName(a.event)}</p>
                </div>
                <div className="dlf-actions">
                  {a.enabled === false ? <Badge>{tr('Paused', 'Pausada')}</Badge> : <Badge tone="success">{tr('Active', 'Ativa')}</Badge>}
                  <Button
                    variant="ghost"
                    loading={saving === `toggle:${a.id}`}
                    disabled={!!saving}
                    onClick={() => write((all) => all.map((x) => (x.id === a.id ? { ...x, enabled: x.enabled === false } : x)), `toggle:${a.id}`, a.enabled === false ? tr('Automation activated.', 'Automação ativada.') : tr('Automation paused.', 'Automação pausada.'))}
                  >
                    {a.enabled === false ? tr('Activate', 'Ativar') : tr('Pause', 'Pausar')}
                  </Button>
                  <Button variant="ghost" disabled={!!saving} onClick={() => setDraft({ originalId: a.id, description: a.description ?? '', event: a.event, instruction: a.instruction, enabled: a.enabled !== false })}>
                    {tr('Edit', 'Editar')}
                  </Button>
                  <Button
                    variant="ghost"
                    loading={saving === `remove:${a.id}`}
                    disabled={!!saving}
                    onClick={() => {
                      if (window.confirm(tr(`Delete the automation “${a.description ?? a.id}”?`, `Excluir a automação “${a.description ?? a.id}”?`))) void write((all) => all.filter((x) => x.id !== a.id), `remove:${a.id}`, tr('Automation deleted.', 'Automação excluída.'));
                    }}
                  >
                    {tr('Delete', 'Excluir')}
                  </Button>
                </div>
              </div>
              <p className="dlf-item-meta dlf-measure">{a.instruction}</p>
            </li>
          ))}
        </ul>
      )}
      {draft && events.data && (
        <form
          className="dlf-form"
          aria-label={draft.originalId ? tr('Edit automation', 'Editar automação') : tr('New automation', 'Nova automação')}
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="dlf-row">
            <Field label={tr('Name', 'Nome')} htmlFor={`${ids}-nome`} hint={tr('To find it in the list.', 'Para achar na lista.')}>
              <input id={`${ids}-nome`} className="dlf-input" maxLength={200} autoComplete="off" placeholder={tr('E.g. Proposal deadline…', 'Ex.: Prazo da proposta…')} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            </Field>
            <Field label={tr('When', 'Quando')} htmlFor={`${ids}-evento`}>
              <select id={`${ids}-evento`} className="dlf-select" value={draft.event} onChange={(e) => setDraft({ ...draft, event: e.target.value })}>
                {events.data.map((ev) => (
                  <option key={ev.name} value={ev.name}>
                    {ev.description}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label={tr('What to do', 'O que fazer')} htmlFor={`${ids}-instr`} hint={tr('Write it as you would ask someone on the team. The assistant receives the event data (number, stage, process).', 'Escreva como pediria a alguém da equipe. O assistente recebe os dados do evento (número, fase, processo).')}>
            <textarea
              id={`${ids}-instr`}
              className="dlf-textarea"
              rows={4}
              required
              minLength={5}
              maxLength={2000}
              placeholder={tr('E.g. If the stage is Proposal, add a note to the deal: send the proposal within 24 hours…', 'Ex.: Se a fase for Proposta, anote no negócio: enviar a proposta em até 24h…')}
              value={draft.instruction}
              onChange={(e) => setDraft({ ...draft, instruction: e.target.value })}
            />
          </Field>
          <label className="dlf-choice">
            <input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
            <span>{tr('Active', 'Ativa')}</span>
          </label>
          <div className="dlf-actions">
            <Button type="submit" variant="primary" loading={saving === 'form'} disabled={draft.instruction.trim().length < 5}>
              {draft.originalId ? tr('Save automation', 'Salvar automação') : tr('Create automation', 'Criar automação')}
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
