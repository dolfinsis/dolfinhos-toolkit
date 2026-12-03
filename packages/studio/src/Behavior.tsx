import { useEffect, useId, useState } from 'react';
import { useResource, useStudio, type Capability, type Kind, type Mode, type Rule, type Settings } from './api.js';
import { Badge, Button, Empty, Field, Loading, Notice, Section } from './ui.js';

const MODES: Record<Mode, { label: string; tone: 'success' | 'warning' | 'danger' }> = {
  auto: { label: 'Faz sozinho', tone: 'success' },
  ask: { label: 'Pergunta antes', tone: 'warning' },
  deny: { label: 'Nunca faz', tone: 'danger' },
};

export const KIND_LABELS: Record<Kind, string> = {
  read: 'Consultar',
  create: 'Criar',
  update: 'Alterar',
  delete: 'Excluir',
  action: 'Ações (mover, arquivar…)',
  send: 'Enviar mensagens',
};

export const CHANNEL_LABELS: Record<string, string> = {
  app: 'Painel',
  bot: 'Bot',
  task: 'Automação',
  api: 'API',
  mcp: 'MCP',
};

const asList = <T,>(v: T | T[] | undefined) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

/** A regra em uma frase: "Bots e automações · Excluir → Nunca faz". */
function describeRule(rule: Rule, capabilities: Map<string, Capability>, channelLabels?: Record<string, string>) {
  const m = rule.match ?? {};
  const parts: string[] = [];
  if (m.actorType) parts.push(m.actorType === 'service' ? 'Bots e automações' : 'Pessoas da equipe');
  if (m.channel) parts.push(`no canal ${asList(m.channel).map((c) => channelLabels?.[c] ?? CHANNEL_LABELS[c] ?? c).join(', ')}`);
  if (m.role) parts.push(`papel ${asList(m.role).join(', ')}`);
  const what = [
    ...asList(m.capability).map((c) => capabilities.get(c)?.title ?? c),
    ...asList(m.kind).map((k) => KIND_LABELS[k] ?? k),
    ...asList(m.entity).map((e) => `área ${e}`),
    ...asList(m.tag).map((t) => `tema ${t}`),
    ...asList(m.risk).map((r) => `risco ${r === 'high' ? 'alto' : r === 'medium' ? 'médio' : 'baixo'}`),
  ];
  parts.push(what.length ? what.join(', ') : 'Qualquer ação');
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
  const { client, labels } = useStudio();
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
      setMessage({ tone: 'success', text: 'Salvo. As próximas conversas já seguem estas regras.' });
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
        title="Regras"
        description="O que o assistente faz sozinho, o que pergunta antes e o que nunca faz nesta empresa. Regras fixas da aplicação continuam valendo: aqui você pode deixar mais restrito, e afrouxar só o que a aplicação permite."
        actions={
          !draft && (
            <Button onClick={() => setDraft(emptyDraft)} disabled={saving}>
              Nova regra
            </Button>
          )
        }
      >
        {!form.rules.length && !draft && <Empty title="Sem regras próprias">Valem as regras da aplicação: consultar é livre e o que muda dados pergunta antes.</Empty>}
        {!!form.rules.length && (
          <ul className="dlf-list">
            {form.rules.map((rule, i) => (
              <li key={i} className="dlf-item">
                <div className="dlf-item-row">
                  <div style={{ minWidth: 0 }}>
                    <p className="dlf-item-title">{describeRule(rule, caps, labels.channels)}</p>
                    {rule.description && <p className="dlf-item-meta">{rule.description}</p>}
                  </div>
                  <div className="dlf-actions">
                    <Badge tone={MODES[rule.mode].tone}>{MODES[rule.mode].label}</Badge>
                    <Button variant="ghost" onClick={() => setForm({ ...form, rules: form.rules.filter((_, j) => j !== i) })} aria-label={`Remover a regra: ${describeRule(rule, caps, labels.channels)}`}>
                      Remover
                    </Button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {draft && (
          <div className="dlf-form" role="group" aria-label="Nova regra">
            <div className="dlf-row">
              <Field label="Para quê" htmlFor={`${ids}-alvo`}>
                <select id={`${ids}-alvo`} className="dlf-select" value={draft.target} onChange={(e) => setDraft({ ...draft, target: e.target.value })}>
                  <optgroup label="Tipo de ação">
                    {(Object.keys(KIND_LABELS) as Kind[]).map((k) => (
                      <option key={k} value={`kind:${k}`}>
                        {KIND_LABELS[k]}
                      </option>
                    ))}
                  </optgroup>
                  {!!capabilities.data?.length && (
                    <optgroup label="Uma ação específica">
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
              <Field label="Quem" htmlFor={`${ids}-quem`}>
                <select id={`${ids}-quem`} className="dlf-select" value={draft.actorType} onChange={(e) => setDraft({ ...draft, actorType: e.target.value as Draft['actorType'] })}>
                  <option value="">Todos</option>
                  <option value="user">Pessoas da equipe (painel)</option>
                  <option value="service">Bots e automações</option>
                </select>
              </Field>
              <Field label="Canal" htmlFor={`${ids}-canal`}>
                <select id={`${ids}-canal`} className="dlf-select" value={draft.channel} onChange={(e) => setDraft({ ...draft, channel: e.target.value as Draft['channel'] })}>
                  <option value="">Todos</option>
                  <option value="app">{labels.channels?.app ?? CHANNEL_LABELS.app}</option>
                  <option value="mcp">{labels.channels?.mcp ?? CHANNEL_LABELS.mcp}</option>
                  <option value="bot">{labels.channels?.bot ?? CHANNEL_LABELS.bot}</option>
                  <option value="task">{labels.channels?.task ?? CHANNEL_LABELS.task}</option>
                </select>
              </Field>
              <Field label="Decisão" htmlFor={`${ids}-modo`}>
                <select id={`${ids}-modo`} className="dlf-select" value={draft.mode} onChange={(e) => setDraft({ ...draft, mode: e.target.value as Mode })}>
                  {(Object.keys(MODES) as Mode[]).map((m) => (
                    <option key={m} value={m}>
                      {MODES[m].label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <Field label="Por quê (opcional)" htmlFor={`${ids}-desc`} hint="Aparece na auditoria e para o assistente explicar quando não puder fazer algo.">
              <input id={`${ids}-desc`} className="dlf-input" maxLength={500} autoComplete="off" placeholder="Ex.: exclusões só pela equipe…" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            </Field>
            <div className="dlf-actions">
              <Button variant="primary" onClick={addRule}>
                Adicionar regra
              </Button>
              <Button variant="ghost" onClick={() => setDraft(null)}>
                Cancelar
              </Button>
            </div>
          </div>
        )}
      </Section>

      <Section title="Preferências" description="Como o assistente e clientes MCP conectados devem trabalhar aqui: tom, vocabulário, regras de negócio e o que priorizar. O bot de atendimento usa as instruções do próprio produto.">
        <Field label="Instruções para o assistente" htmlFor={`${ids}-instr`}>
          <textarea
            id={`${ids}-instr`}
            className="dlf-textarea"
            rows={5}
            maxLength={10_000}
            placeholder="Ex.: Chame negócios de oportunidades. Sempre informe valores com centavos…"
            value={form.instructions ?? ''}
            onChange={(e) => setForm({ ...form, instructions: e.target.value })}
          />
        </Field>
      </Section>

      <Section title="Limite de gasto" description="Ao chegar no limite do mês, o assistente e o bot param de responder até o mês virar ou alguém aumentar o limite. Em branco: sem limite.">
        <Field label={`Limite mensal${currency ? ` (${currency})` : ''}`} htmlFor={`${ids}-budget`}>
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
          Salvar alterações
        </Button>
        {dirty && (
          <Button variant="ghost" disabled={saving} onClick={() => setForm(settings.data)}>
            Descartar
          </Button>
        )}
      </div>
    </div>
  );
}
