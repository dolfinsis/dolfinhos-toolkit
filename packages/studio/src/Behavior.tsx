import { useEffect, useId, useState } from 'react';
import { useResource, useStudio, type Capability, type Kind, type Mode, type Rule, type Settings, type StudioLabels, type Text, type Translate } from './api.js';
import { Badge, Button, channelLabel, Empty, Field, Loading, Notice, Section } from './ui.js';

const MODES: Record<Mode, { label: Text; tone: 'success' | 'warning' | 'danger' }> = {
  auto: { label: ['Does it alone', 'Faz sozinho'], tone: 'success' },
  ask: { label: ['Asks first', 'Pergunta antes'], tone: 'warning' },
  deny: { label: ['Never does it', 'Nunca faz'], tone: 'danger' },
};

const KIND_LABELS: Record<Kind, Text> = {
  read: ['Read', 'Consultar'],
  create: ['Create', 'Criar'],
  update: ['Change', 'Alterar'],
  delete: ['Delete', 'Excluir'],
  action: ['Actions (move, archive…)', 'Ações (mover, arquivar…)'],
  send: ['Send messages', 'Enviar mensagens'],
};

const asList = <T,>(v: T | T[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

/** A regra em uma frase: "Bots e automações · Excluir → Nunca faz". */
function describeRule(rule: Rule, capabilities: Map<string, Capability>, labels: StudioLabels, tr: Translate) {
  const m = rule.match ?? {};
  const parts: string[] = [];
  if (m.actorType) parts.push(m.actorType === 'service' ? tr('Bots and automations', 'Bots e automações') : tr('Team members', 'Pessoas da equipe'));
  if (m.channel) parts.push(tr(`on channel ${asList(m.channel).map((c) => channelLabel(c, labels, tr)).join(', ')}`, `no canal ${asList(m.channel).map((c) => channelLabel(c, labels, tr)).join(', ')}`));
  if (m.role) parts.push(tr(`role ${asList(m.role).join(', ')}`, `papel ${asList(m.role).join(', ')}`));
  const what = [
    ...asList(m.capability).map((c) => capabilities.get(c)?.title ?? c),
    ...asList(m.kind).map((k) => tr(...KIND_LABELS[k])),
    ...asList(m.entity).map((e) => tr(`area ${e}`, `área ${e}`)),
    ...asList(m.tag).map((t) => tr(`tag ${t}`, `tema ${t}`)),
    ...asList(m.risk).map((r) => tr(`${r === 'high' ? tr('high', 'alto') : r === 'medium' ? tr('medium', 'médio') : tr('low', 'baixo')} risk`, `risco ${r === 'high' ? tr('high', 'alto') : r === 'medium' ? tr('medium', 'médio') : tr('low', 'baixo')}`)),
  ];
  parts.push(what.length ? what.join(', ') : tr('Any action', 'Qualquer ação'));
  return parts.join(' · ');
}

interface Draft {
  target: string; // `kind:create` ou `cap:<nome>`
  actorType: '' | 'user' | 'service';
  channel: '' | 'app' | 'bot' | 'task' | 'mcp';
  mode: Mode;
  description: string;
}

const emptyDraft: Draft = { target: 'kind:create', actorType: '', channel: '', mode: 'ask', description: '' };

/**
 * O comportamento do assistente nesta empresa: o que faz sozinho, o que
 * pergunta e o que nunca faz; preferências; e o limite de gasto do mês.
 */
export function BehaviorSettings({ currency }: { currency?: string | null }) {
  const { client, labels, tr } = useStudio();
  const ids = useId();
  const settings = useResource(() => client.settings(), [client]);
  const capabilities = useResource(() => client.capabilities().catch(() => [] as Capability[]), [client]);
  const [form, setForm] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (settings.data) setForm(settings.data);
  }, [settings.data]);

  const caps = new Map((capabilities.data ?? []).map((c) => [c.name, c]));
  const dirty = !!form && !!settings.data && JSON.stringify(form) !== JSON.stringify(settings.data);

  async function save(next: Settings) {
    setSaving(true);
    setMessage(null);
    try {
      // Automações são editadas em outra tela: parte da versão mais nova para não apagar o que mudou lá.
      const fresh = await client.settings();
      const saved = await client.saveSettings({
        rules: next.rules,
        ...(next.instructions?.trim() ? { instructions: next.instructions } : {}),
        automations: fresh.automations ?? [],
        ...(next.budget ? { budget: next.budget } : {}),
      });
      settings.setData(saved);
      setForm(saved);
      setMessage({ tone: 'success', text: tr('Saved. The next conversations already follow these rules.', 'Salvo. As próximas conversas já seguem estas regras.') });
    } catch (e) {
      setMessage({ tone: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setSaving(false);
    }
  }

  function addRule() {
    if (!draft || !form) return;
    const [type, value] = draft.target.split(/:(.*)/s) as [string, string];
    const rule: Rule = {
      mode: draft.mode,
      match: {
        ...(type === 'cap' ? { capability: value } : { kind: value as Kind }),
        ...(draft.actorType ? { actorType: draft.actorType } : {}),
        ...(draft.channel ? { channel: draft.channel } : {}),
      },
      ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
    };
    setForm({ ...form, rules: [...form.rules, rule] });
    setDraft(null);
  }

  if (settings.error && !form) return <Notice tone="error">{settings.error}</Notice>;
  if (!form) return <Loading />;

  const budgetValue = form.budget?.monthly;
  return (
    <div className="dlf-stack">
      {message && <Notice tone={message.tone}>{message.text}</Notice>}

      <Section
        title={tr('Rules', 'Regras')}
        description={tr('What the assistant does alone, what it asks first and what it never does in this company. The application\'s fixed rules still apply: here you can make things stricter, and loosen only what the application allows.', 'O que o assistente faz sozinho, o que pergunta antes e o que nunca faz nesta empresa. Regras fixas da aplicação continuam valendo: aqui você pode deixar mais restrito, e afrouxar só o que a aplicação permite.')}
        actions={
          !draft && (
            <Button onClick={() => setDraft(emptyDraft)} disabled={saving}>
              {tr('New rule', 'Nova regra')}
            </Button>
          )
        }
      >
        {!form.rules.length && !draft && <Empty title={tr('No rules of your own', 'Sem regras próprias')}>{tr('The application\'s rules apply: reading is free, and anything that changes data asks first.', 'Valem as regras da aplicação: consultar é livre e o que muda dados pergunta antes.')}</Empty>}
        {!!form.rules.length && (
          <ul className="dlf-list">
            {form.rules.map((rule, i) => (
              <li key={i} className="dlf-item">
                <div className="dlf-item-row">
                  <div style={{ minWidth: 0 }}>
                    <p className="dlf-item-title">{describeRule(rule, caps, labels, tr)}</p>
                    {rule.description && <p className="dlf-item-meta">{rule.description}</p>}
                  </div>
                  <div className="dlf-actions">
                    <Badge tone={MODES[rule.mode].tone}>{tr(...MODES[rule.mode].label)}</Badge>
                    <Button variant="ghost" onClick={() => setForm({ ...form, rules: form.rules.filter((_, j) => j !== i) })} aria-label={tr(`Remove the rule: ${describeRule(rule, caps, labels, tr)}`, `Remover a regra: ${describeRule(rule, caps, labels, tr)}`)}>
                      {tr('Remove', 'Remover')}
                    </Button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {draft && (
          <div className="dlf-form" role="group" aria-label={tr('New rule', 'Nova regra')}>
            <div className="dlf-row">
              <Field label={tr('For what', 'Para quê')} htmlFor={`${ids}-alvo`}>
                <select id={`${ids}-alvo`} className="dlf-select" value={draft.target} onChange={(e) => setDraft({ ...draft, target: e.target.value })}>
                  <optgroup label={tr('Kind of action', 'Tipo de ação')}>
                    {(Object.keys(KIND_LABELS) as Kind[]).map((k) => (
                      <option key={k} value={`kind:${k}`}>
                        {tr(...KIND_LABELS[k])}
                      </option>
                    ))}
                  </optgroup>
                  {!!capabilities.data?.length && (
                    <optgroup label={tr('A specific action', 'Uma ação específica')}>
                      {[...capabilities.data]
                        .sort((a, b) => (a.title ?? a.name).localeCompare(b.title ?? b.name))
                        .map((c) => (
                          <option key={c.name} value={`cap:${c.name}`}>
                            {c.title ?? c.name}
                          </option>
                        ))}
                    </optgroup>
                  )}
                </select>
              </Field>
              <Field label={tr('Who', 'Quem')} htmlFor={`${ids}-quem`}>
                <select id={`${ids}-quem`} className="dlf-select" value={draft.actorType} onChange={(e) => setDraft({ ...draft, actorType: e.target.value as Draft['actorType'] })}>
                  <option value="">{tr('All', 'Todos')}</option>
                  <option value="user">{tr('Team members (dashboard)', 'Pessoas da equipe (painel)')}</option>
                  <option value="service">{tr('Bots and automations', 'Bots e automações')}</option>
                </select>
              </Field>
              <Field label={tr('Channel', 'Canal')} htmlFor={`${ids}-canal`}>
                <select id={`${ids}-canal`} className="dlf-select" value={draft.channel} onChange={(e) => setDraft({ ...draft, channel: e.target.value as Draft['channel'] })}>
                  <option value="">{tr('All', 'Todos')}</option>
                  <option value="app">{channelLabel('app', labels, tr)}</option>
                  <option value="mcp">{channelLabel('mcp', labels, tr)}</option>
                  <option value="bot">{channelLabel('bot', labels, tr)}</option>
                  <option value="task">{channelLabel('task', labels, tr)}</option>
                </select>
              </Field>
              <Field label={tr('Decision', 'Decisão')} htmlFor={`${ids}-modo`}>
                <select id={`${ids}-modo`} className="dlf-select" value={draft.mode} onChange={(e) => setDraft({ ...draft, mode: e.target.value as Mode })}>
                  {(Object.keys(MODES) as Mode[]).map((m) => (
                    <option key={m} value={m}>
                      {tr(...MODES[m].label)}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <Field label={tr('Why (optional)', 'Por quê (opcional)')} htmlFor={`${ids}-desc`} hint={tr('Shown in the audit, and used by the assistant to explain when it can\'t do something.', 'Aparece na auditoria e para o assistente explicar quando não puder fazer algo.')}>
              <input id={`${ids}-desc`} className="dlf-input" maxLength={500} autoComplete="off" placeholder={tr('E.g. only the team can delete…', 'Ex.: exclusões só pela equipe…')} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            </Field>
            <div className="dlf-actions">
              <Button variant="primary" onClick={addRule}>
                {tr('Add rule', 'Adicionar regra')}
              </Button>
              <Button variant="ghost" onClick={() => setDraft(null)}>
                {tr('Cancel', 'Cancelar')}
              </Button>
            </div>
          </div>
        )}
      </Section>

      <Section title={tr('Preferences', 'Preferências')} description={tr('How the assistant and connected MCP clients should work here: tone, vocabulary, business rules and priorities. The support bot uses the product\'s own instructions.', 'Como o assistente e clientes MCP conectados devem trabalhar aqui: tom, vocabulário, regras de negócio e o que priorizar. O bot de atendimento usa as instruções do próprio produto.')}>
        <Field label={tr('Instructions for the assistant', 'Instruções para o assistente')} htmlFor={`${ids}-instr`}>
          <textarea
            id={`${ids}-instr`}
            className="dlf-textarea"
            rows={5}
            maxLength={10_000}
            placeholder={tr('E.g. Call deals opportunities. Always show amounts with cents…', 'Ex.: Chame negócios de oportunidades. Sempre informe valores com centavos…')}
            value={form.instructions ?? ''}
            onChange={(e) => setForm({ ...form, instructions: e.target.value })}
          />
        </Field>
      </Section>

      <Section title={tr('Spending limit', 'Limite de gasto')} description={tr('When the monthly limit is reached, the assistant and the bot stop answering until the next month or until someone raises it. Blank: no limit.', 'Ao chegar no limite do mês, o assistente e o bot param de responder até o mês virar ou alguém aumentar o limite. Em branco: sem limite.')}>
        <Field label={tr(`Monthly limit${currency ? ` (${currency})` : ''}`, `Limite mensal${currency ? ` (${currency})` : ''}`)} htmlFor={`${ids}-budget`}>
          <input
            id={`${ids}-budget`}
            className="dlf-input"
            style={{ maxWidth: '12rem' }}
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            autoComplete="off"
            value={budgetValue ?? ''}
            onChange={(e) => {
              const n = Number(e.target.value);
              const { budget: _b, ...rest } = form;
              setForm(e.target.value === '' || !(n > 0) ? rest : { ...rest, budget: { monthly: n } });
            }}
          />
        </Field>
      </Section>

      <div className="dlf-actions">
        <Button variant="primary" loading={saving} disabled={!dirty} onClick={() => save(form)}>
          {tr('Save changes', 'Salvar alterações')}
        </Button>
        {dirty && (
          <Button variant="ghost" disabled={saving} onClick={() => setForm(settings.data)}>
            {tr('Discard', 'Descartar')}
          </Button>
        )}
      </div>
    </div>
  );
}
