import { useId, useState } from 'react';
import { useResource, useStudio, type Connector } from './api.js';
import { Badge, Button, Empty, Field, formatDateTime, Loading, Notice, Section } from './ui.js';

const STATUS = {
  on: <Badge tone="success">Ligado</Badge>,
  paused: <Badge tone="warning">Desligado</Badge>,
  off: <Badge>Não configurado</Badge>,
};

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Preenche os dados, testa no provedor e liga. Segredo em branco mantém o salvo. */
function ConnectorForm({ connector, onDone, onCancel }: { connector: Connector; onDone: (saved: Connector) => void; onCancel: () => void }) {
  const { client } = useStudio();
  const id = useId();
  // Segredos começam vazios: o salvo só volta pelo final, e em branco o servidor mantém o que tem.
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(connector.fields.map((f) => [f.name, f.secret ? '' : (connector.values[f.name] ?? f.options?.[0]?.value ?? '')])),
  );
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [result, setResult] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const missing = connector.fields.some((f) => !f.optional && !values[f.name]?.trim() && !(f.secret && connector.values[f.name]));

  const edit = (name: string, value: string) => {
    setValues({ ...values, [name]: value });
    setResult(null);
  };

  async function test() {
    setBusy('test');
    setResult(null);
    try {
      const r = await client.testConnector(connector.id, values);
      setResult(r.ok ? { tone: 'success', text: 'Funcionou. Já pode ligar.' } : { tone: 'error', text: r.message });
    } catch (e) {
      setResult({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    setBusy('save');
    setResult(null);
    try {
      onDone(await client.saveConnector(connector.id, values));
    } catch (e) {
      setResult({ tone: 'error', text: errorText(e) });
      setBusy(null);
    }
  }

  return (
    <form
      className="dlf-form"
      aria-label={`Configurar ${connector.label}`}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {connector.helpUrl && (
        <p className="dlf-hint">
          <a className="dlf-link" href={connector.helpUrl} target="_blank" rel="noopener noreferrer">
            Como conseguir estes dados
          </a>{' '}
          (abre o site do provedor)
        </p>
      )}
      <div className="dlf-row">
        {connector.fields.map((f) => {
          const saved = f.secret ? connector.values[f.name] : undefined;
          const hint = [f.help, saved ? `Salvo: ${saved}. Em branco, continua o mesmo.` : null, f.optional ? 'Opcional.' : null].filter(Boolean).join(' ');
          return (
            <Field key={f.name} label={f.label} htmlFor={`${id}-${f.name}`} {...(hint ? { hint } : {})}>
              {f.options ? (
                <select id={`${id}-${f.name}`} className="dlf-select" value={values[f.name] ?? ''} onChange={(e) => edit(f.name, e.target.value)}>
                  {f.options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={`${id}-${f.name}`}
                  className="dlf-input"
                  type={f.secret ? 'password' : 'text'}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={2000}
                  required={!f.optional && !saved}
                  placeholder={saved ? 'Manter o salvo' : (f.placeholder ?? '')}
                  value={values[f.name] ?? ''}
                  onChange={(e) => edit(f.name, e.target.value)}
                />
              )}
            </Field>
          );
        })}
      </div>
      <p className="dlf-hint">Os dados são testados no provedor antes de ligar e ficam criptografados. Senhas e tokens não aparecem de novo, nem aqui.</p>
      {result && <Notice tone={result.tone}>{result.text}</Notice>}
      <div className="dlf-actions">
        <Button type="submit" variant="primary" loading={busy === 'save'} disabled={missing || !!busy}>
          Testar e ligar
        </Button>
        <Button loading={busy === 'test'} disabled={missing || !!busy} onClick={test}>
          Só testar
        </Button>
        <Button variant="ghost" disabled={!!busy} onClick={onCancel}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}

function ConnectorItem({ connector, onChange }: { connector: Connector; onChange: (next: Connector) => void }) {
  const { client, locale } = useStudio();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<'toggle' | 'remove' | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const actions = connector.actions.map((a) => a.title).join(', ');

  async function toggle() {
    setBusy('toggle');
    setMessage(null);
    try {
      const next = await client.enableConnector(connector.id, connector.status !== 'on');
      onChange(next);
      setMessage({ tone: 'success', text: next.status === 'on' ? 'Ligado. Os operadores já podem usar.' : 'Desligado. Os dados continuam salvos.' });
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!window.confirm(`Apagar os dados do conector ${connector.label}? Os operadores deixam de usar e será preciso configurar de novo.`)) return;
    setBusy('remove');
    setMessage(null);
    try {
      await client.removeConnector(connector.id);
      onChange({ ...connector, status: 'off', values: {} });
    } catch (e) {
      setMessage({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <li className="dlf-item">
      <div className="dlf-item-row">
        <div style={{ minWidth: 0 }}>
          <p className="dlf-item-title">{connector.label}</p>
          <p className="dlf-item-meta">{connector.description}</p>
          {actions && <p className="dlf-item-meta">Dá aos operadores: {actions}</p>}
          {connector.status !== 'off' && connector.updatedAt && (
            <p className="dlf-item-meta">
              Alterado em <time dateTime={connector.updatedAt}>{formatDateTime(connector.updatedAt, locale)}</time>
            </p>
          )}
        </div>
        <div className="dlf-actions">
          {STATUS[connector.status]}
          {!editing && connector.status === 'off' && (
            <Button onClick={() => setEditing(true)}>
              Configurar
            </Button>
          )}
          {!editing && connector.status !== 'off' && (
            <>
              <Button variant="ghost" loading={busy === 'toggle'} disabled={!!busy} onClick={toggle}>
                {connector.status === 'on' ? 'Desligar' : 'Ligar'}
              </Button>
              <Button variant="ghost" disabled={!!busy} onClick={() => setEditing(true)}>
                Editar
              </Button>
              <Button variant="ghost" loading={busy === 'remove'} disabled={!!busy} onClick={remove}>
                Apagar
              </Button>
            </>
          )}
        </div>
      </div>
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {editing && (
        <ConnectorForm
          connector={connector}
          onCancel={() => setEditing(false)}
          onDone={(saved) => {
            setEditing(false);
            onChange(saved);
            setMessage({ tone: 'success', text: 'Testado e ligado. Os operadores já podem usar.' });
          }}
        />
      )}
    </li>
  );
}

/** Conectores da empresa: escolher, colar a credencial, testar e ligar. */
export function ConnectorsSettings() {
  const { client } = useStudio();
  const list = useResource(() => client.connectors(), [client]);
  return (
    <Section
      title="Conectores"
      description="Os canais e serviços que os operadores podem usar, com a conta desta empresa. Cada conector é testado antes de ligar, e as ações dele só aparecem enquanto estiver ligado."
    >
      {list.error && <Notice tone="error">{list.error}</Notice>}
      {list.loading && !list.data && <Loading />}
      {list.data && !list.data.length && <Empty title="A aplicação não oferece conectores">Quem instalou o Dolfinhos escolhe quais conectores aparecem aqui.</Empty>}
      {!!list.data?.length && (
        <ul className="dlf-list">
          {list.data.map((c) => (
            <ConnectorItem key={c.id} connector={c} onChange={(next) => list.setData(list.data!.map((x) => (x.id === next.id ? { ...x, ...next } : x)))} />
          ))}
        </ul>
      )}
    </Section>
  );
}
