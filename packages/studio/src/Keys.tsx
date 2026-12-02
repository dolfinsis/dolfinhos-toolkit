import { useId, useState, type ReactNode } from 'react';
import { useEffect } from 'react';
import { useResource, useStudio, type ModelsOverview, type ProviderCredential } from './api.js';
import { Badge, Button, Empty, Field, formatDateTime, Loading, Notice, Section } from './ui.js';

function ProviderKey({
  provider,
  onChanged,
  children,
  compact,
}: {
  provider: ProviderCredential;
  onChanged: (change: 'saved' | 'removed') => Promise<void>;
  children?: ReactNode;
  compact?: boolean;
}) {
  const { client, locale } = useStudio();
  const id = useId();
  const [editing, setEditing] = useState(!provider.configured);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [message, setMessage] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);

  async function save() {
    setBusy('save');
    setMessage(null);
    try {
      await client.saveCredential(provider.name, value.trim());
      setValue('');
      setEditing(false);
      setMessage({ tone: 'success', text: 'Chave testada e salva.' });
      await onChanged('saved');
    } catch (e) {
      setMessage({
        tone: 'error',
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!window.confirm(`Remover a chave da ${provider.label}? O assistente e o bot deixam de usar esta conta.${provider.whenMissing ? ` ${provider.whenMissing}` : ''}`)) return;
    setBusy('remove');
    setMessage(null);
    try {
      await client.removeCredential(provider.name);
      setEditing(true);
      setMessage({ tone: 'success', text: 'Chave removida.' });
      await onChanged('removed');
    } catch (e) {
      setMessage({
        tone: 'error',
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusy(null);
    }
  }

  return (
    <li className="dlf-item">
      <div className="dlf-item-row">
        <div style={{ minWidth: 0 }}>
          <p className="dlf-item-title">{provider.label}</p>
          {provider.configured && provider.updatedAt ? (
            <p className="dlf-item-meta">
              Chave terminada em{' '}
              <span translate="no" style={{ fontVariantNumeric: 'tabular-nums' }}>
                …{provider.last4}
              </span>{' '}
              · salva em <time dateTime={provider.updatedAt}>{formatDateTime(provider.updatedAt, locale)}</time>
            </p>
          ) : (
            <>
              {provider.description && <p className="dlf-item-meta">{provider.description}</p>}
              {provider.whenMissing && !compact && <p className="dlf-item-meta">{provider.whenMissing}</p>}
            </>
          )}
        </div>
        <div className="dlf-actions">
          {provider.configured ? <Badge tone="success">Configurada</Badge> : <Badge>Sem chave</Badge>}
          {provider.configured && !editing && (
            <>
              <Button variant="ghost" disabled={!!busy} onClick={() => setEditing(true)}>
                Trocar
              </Button>
              <Button variant="ghost" loading={busy === 'remove'} disabled={!!busy} onClick={remove}>
                Remover
              </Button>
            </>
          )}
        </div>
      </div>
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {editing && (
        <form
          className="dlf-field"
          style={{ gap: '0.75rem', maxWidth: '32rem' }}
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Field
            label={provider.configured ? 'Nova chave' : 'Chave de API'}
            htmlFor={`${id}-chave`}
            hint="A chave é testada no provedor antes de salvar e fica criptografada. Ninguém consegue vê-la depois, nem aqui."
          >
            <input
              id={`${id}-chave`}
              className="dlf-input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              maxLength={500}
              placeholder="sk-…"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </Field>
          <div className="dlf-actions">
            <Button type="submit" variant="primary" loading={busy === 'save'} disabled={value.trim().length < 8}>
              Testar e salvar
            </Button>
            {provider.configured && (
              <Button variant="ghost" onClick={() => setEditing(false)}>
                Cancelar
              </Button>
            )}
          </div>
        </form>
      )}
      {children}
    </li>
  );
}

/** As chaves de API que esta empresa usa nos provedores de IA. Cada empresa paga o próprio uso. */
export function ProviderKeys() {
  const { client } = useStudio();
  const list = useResource(() => client.credentials(), [client]);
  return (
    <Section
      title="Chave de IA"
      description="A conta do provedor de IA que esta empresa usa. O gasto do assistente, do bot e das automações vai para ela, e a aba Custos mostra quanto."
    >
      {list.error && <Notice tone="error">{list.error}</Notice>}
      {list.loading && !list.data && <Loading />}
      {list.data && !list.data.length && <Empty title="A aplicação não usa chaves por empresa" />}
      {!!list.data?.length && (
        <ul className="dlf-list">
          {list.data.map((p) => (
            <ProviderKey key={p.name} provider={p} onChanged={() => list.reload()} />
          ))}
        </ul>
      )}
    </Section>
  );
}

/** Escolha do provedor em uso e de um modelo por papel, da lista que a chave da empresa enxerga. */
function ModelChooser({ overview, provider, onSaved, onCancel }: { overview: ModelsOverview; provider: string; onSaved: () => Promise<void>; onCancel: () => void }) {
  const { client } = useStudio();
  const id = useId();
  const label = overview.providers.find((p) => p.name === provider)?.label ?? provider;
  const list = useResource(() => client.availableModels(provider), [client, provider]);
  // Começa no que já vale para este provedor ou, se ele é novo para a empresa, nos modelos sugeridos.
  const suggested = overview.providers.find((p) => p.name === provider)?.defaults ?? {};
  const start = overview.chosen?.provider === provider ? overview.chosen.models : overview.active?.provider === provider ? overview.active.models : suggested;
  const [models, setModels] = useState<Record<string, string>>(start);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Papel sem um modelo da lista: o sugerido, se a chave o enxerga; senão, o primeiro da lista.
  useEffect(() => {
    if (!list.data?.length) return;
    const inList = (id: string | undefined) => !!id && list.data!.some((m) => m.id === id);
    setModels((current) =>
      Object.fromEntries(overview.roles.map((r) => [r.name, inList(current[r.name]) ? current[r.name]! : inList(suggested[r.name]) ? suggested[r.name]! : list.data![0]!.id])),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.data, overview.roles]);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await client.chooseModels({ provider, models });
      await onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      className="dlf-form"
      aria-label={`Modelos do ${label}`}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <p className="dlf-item-title">Usar {label}</p>
      {list.error && <Notice tone="error">{list.error}</Notice>}
      {list.loading && !list.data && <Loading label="Buscando os modelos desta chave…" />}
      {list.data && !list.data.length && <Notice tone="error">A chave não enxerga nenhum modelo de texto neste provedor.</Notice>}
      {!!list.data?.length && (
        <div className="dlf-row">
          {overview.roles.map((role) => (
            <Field key={role.name} label={role.label} htmlFor={`${id}-${role.name}`} hint={role.description}>
              <select id={`${id}-${role.name}`} className="dlf-select" value={models[role.name] ?? ''} onChange={(e) => setModels({ ...models, [role.name]: e.target.value })}>
                {list.data!.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label ? `${m.label} (${m.id})` : m.id}
                  </option>
                ))}
              </select>
            </Field>
          ))}
        </div>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      <div className="dlf-actions">
        <Button type="submit" variant="primary" loading={saving} disabled={!list.data?.length}>
          Usar estes modelos
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}

/**
 * O modelo de IA da empresa: a chave de cada provedor (DeepSeek, Claude,
 * ChatGPT…), qual deles está em uso e o modelo de cada papel.
 */
export function ModelSettings() {
  const { client } = useStudio();
  const overview = useResource(() => client.models(), [client]);
  const keys = useResource(() => client.credentials(), [client]);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [message, setMessage] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);
  const refresh = async () => {
    await Promise.all([overview.reload(), keys.reload()]);
  };
  const o = overview.data;
  const labelOf = (name: string) => o?.providers.find((p) => p.name === name)?.label ?? name;
  const roleLabel = (name: string) => o?.roles.find((r) => r.name === name)?.label ?? name;

  async function reset() {
    if (!window.confirm('Voltar ao automático? A empresa passa a usar a primeira chave cadastrada com os modelos sugeridos, ou a conta da plataforma.')) return;
    try {
      await client.resetModels();
      setMessage({ tone: 'success', text: 'Voltou ao automático.' });
      await refresh();
    } catch (e) {
      setMessage({
        tone: 'error',
        text: e instanceof Error ? e.message : String(e),
      });
    }
  }

  if (!o || !keys.data) {
    const failure = overview.error ?? keys.error;
    return failure ? <Notice tone="error">{failure}</Notice> : <Loading />;
  }
  const whenMissing = keys.data.find((k) => k.whenMissing)?.whenMissing;
  const chosenKeySaved = !!o.chosen && !!keys.data.find((k) => k.name === o.chosen!.provider)?.configured;

  return (
    <div className="dlf-stack">
      <Section
        title="Modelo de IA"
        description="Qual provedor de IA esta empresa usa, com a chave dela, e o modelo de cada parte do assistente. O gasto vai para a conta do provedor, e a aba Custos mostra quanto."
      >
        {message && <Notice tone={message.tone}>{message.text}</Notice>}
        {o.active ? (
          <div className="dlf-notice">
            <p className="dlf-item-title">
              Em uso: {labelOf(o.active.provider)} {o.active.source === 'empresa' ? '(chave da empresa)' : '(conta de IA da plataforma)'}
            </p>
            <dl className="dlf-dl">
              {Object.entries(o.active.models).map(([role, model]) => (
                <div key={role} style={{ display: 'contents' }}>
                  <dt>{roleLabel(role)}</dt>
                  <dd translate="no">{model}</dd>
                </div>
              ))}
            </dl>
            {o.chosen && (
              <div className="dlf-actions" style={{ marginTop: '0.75rem' }}>
                <Button variant="ghost" onClick={reset}>
                  Voltar ao automático
                </Button>
              </div>
            )}
          </div>
        ) : (
          <Notice tone="error">Esta empresa está sem IA: cadastre a chave de um provedor abaixo.</Notice>
        )}
        {o.active?.source === 'plataforma' && whenMissing && <p className="dlf-muted dlf-measure">{whenMissing}</p>}
        {o.chosen && !chosenKeySaved && (
          <Notice tone="error">A chave do {labelOf(o.chosen.provider)} foi removida: a empresa voltou para o que está em uso acima.</Notice>
        )}
      </Section>

      <Section title="Provedores" description="Cadastre a chave de um ou mais provedores e escolha qual usar.">
        {!keys.data.length && <Empty title="A aplicação não usa chaves por empresa" />}
        {!!keys.data.length && (
          <ul className="dlf-list">
            {keys.data.map((p) => {
              const inUse = o.active?.source === 'empresa' && o.active.provider === p.name;
              return (
                <ProviderKey
                  key={p.name}
                  provider={p}
                  compact
                  onChanged={async (change) => {
                    await refresh();
                    // Chave nova de um provedor que não está em uso: já abre a escolha dos modelos.
                    if (change === 'saved' && !inUse) setChoosing(p.name);
                    if (change === 'removed' && choosing === p.name) setChoosing(null);
                  }}
                >
                  {p.configured && choosing !== p.name && (
                    <div className="dlf-actions">
                      {inUse && <Badge tone="accent">Em uso</Badge>}
                      <Button variant={inUse ? 'ghost' : 'secondary'} onClick={() => setChoosing(p.name)}>
                        {inUse ? 'Trocar os modelos' : `Usar ${p.label}`}
                      </Button>
                    </div>
                  )}
                  {choosing === p.name && (
                    <ModelChooser
                      overview={o}
                      provider={p.name}
                      onCancel={() => setChoosing(null)}
                      onSaved={async () => {
                        setChoosing(null);
                        setMessage({
                          tone: 'success',
                          text: `Pronto: esta empresa agora usa ${p.label}.`,
                        });
                        await refresh();
                      }}
                    />
                  )}
                </ProviderKey>
              );
            })}
          </ul>
        )}
      </Section>
    </div>
  );
}
