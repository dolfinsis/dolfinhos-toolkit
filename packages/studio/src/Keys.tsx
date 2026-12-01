import { useId, useState } from 'react';
import { useResource, useStudio, type ProviderCredential } from './api.js';
import { Badge, Button, Empty, Field, formatDateTime, Loading, Notice, Section } from './ui.js';

function ProviderKey({ provider, onChanged }: { provider: ProviderCredential; onChanged: () => Promise<void> }) {
  const { client, locale } = useStudio();
  const id = useId();
  const [editing, setEditing] = useState(!provider.configured);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  async function save() {
    setBusy('save');
    setMessage(null);
    try {
      await client.saveCredential(provider.name, value.trim());
      setValue('');
      setEditing(false);
      setMessage({ tone: 'success', text: 'Chave testada e salva. A partir de agora o uso de IA desta empresa vai para esta conta.' });
      await onChanged();
    } catch (e) {
      setMessage({ tone: 'error', text: e instanceof Error ? e.message : String(e) });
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
      await onChanged();
    } catch (e) {
      setMessage({ tone: 'error', text: e instanceof Error ? e.message : String(e) });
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
              Chave terminada em <span translate="no" style={{ fontVariantNumeric: 'tabular-nums' }}>…{provider.last4}</span> · salva em{' '}
              <time dateTime={provider.updatedAt}>{formatDateTime(provider.updatedAt, locale)}</time>
            </p>
          ) : (
            <>
              {provider.description && <p className="dlf-item-meta">{provider.description}</p>}
              {provider.whenMissing && <p className="dlf-item-meta">{provider.whenMissing}</p>}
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
          <Field label={provider.configured ? 'Nova chave' : 'Chave de API'} htmlFor={`${id}-chave`} hint="A chave é testada no provedor antes de salvar e fica criptografada. Ninguém consegue vê-la depois, nem aqui.">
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
    </li>
  );
}

/** As chaves de API que esta empresa usa nos provedores de IA. Cada empresa paga o próprio uso. */
export function ProviderKeys() {
  const { client } = useStudio();
  const list = useResource(() => client.credentials(), [client]);
  return (
    <Section title="Chave de IA" description="A conta do provedor de IA que esta empresa usa. O gasto do assistente, do bot e das automações vai para ela, e a aba Custos mostra quanto.">
      {list.error && <Notice tone="error">{list.error}</Notice>}
      {list.loading && !list.data && <Loading />}
      {list.data && !list.data.length && <Empty title="A aplicação não usa chaves por empresa" />}
      {!!list.data?.length && (
        <ul className="dlf-list">
          {list.data.map((p) => (
            <ProviderKey key={p.name} provider={p} onChanged={list.reload} />
          ))}
        </ul>
      )}
    </Section>
  );
}
