import { useState } from 'react';
import { useResource, useStudio, type Fact, type FactSubject } from './api.js';
import { Button, Empty, formatDateTime, Loading, Notice, Section } from './ui.js';

function FactList({ subject, emptyText }: { subject: Pick<FactSubject, 'type' | 'id'>; emptyText: string }) {
  const { client, locale, tr } = useStudio();
  const facts = useResource(() => client.facts(subject), [client, subject.type, subject.id]);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function forget(fact: Fact) {
    if (!window.confirm(tr(`Forget “${fact.text}”? The assistant stops using it in future conversations.`, `Esquecer “${fact.text}”? O assistente deixa de usar isso nas próximas conversas.`))) return;
    setRemoving(fact.id);
    setError(null);
    try {
      await client.forget(fact.id);
      await facts.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRemoving(null);
    }
  }

  if (facts.error) return <Notice tone="error">{facts.error}</Notice>;
  if (!facts.data) return <Loading />;
  if (!facts.data.length) return <Empty title={tr('Nothing saved', 'Nada guardado')}>{emptyText}</Empty>;
  return (
    <>
      {error && <Notice tone="error">{error}</Notice>}
      <ul className="dlf-list">
        {facts.data.map((f) => (
          <li key={f.id} className="dlf-item">
            <div className="dlf-item-row">
              <div style={{ minWidth: 0 }}>
                <p className="dlf-item-title" style={{ fontWeight: 400 }}>
                  {f.text}
                </p>
                <p className="dlf-item-meta">
                  <time dateTime={f.createdAt}>{formatDateTime(f.createdAt, locale)}</time>
                  {f.createdBy?.name ? tr(` · by ${f.createdBy.name}`, ` · por ${f.createdBy.name}`) : f.createdBy?.type === 'service' ? tr(' · by the bot', ' · pelo bot') : ''}
                </p>
              </div>
              <Button variant="ghost" loading={removing === f.id} disabled={!!removing} onClick={() => forget(f)} aria-label={tr(`Forget: ${f.text}`, `Esquecer: ${f.text}`)}>
                {tr('Forget', 'Esquecer')}
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

/** O que o assistente e o bot lembram de cada pessoa, para quem administra conferir e apagar. */
export function MemoryBrowser() {
  const { client, labels, locale, tr } = useStudio();
  const subjects = useResource(() => client.factSubjects(), [client]);
  const [open, setOpen] = useState<FactSubject | null>(null);
  const typeLabel = (type: string) => labels.subjects?.[type] ?? type;

  if (open) {
    return (
      <Section
        title={open.label ?? open.id}
        description={tr(`${typeLabel(open.type)}. What the assistant remembers in future conversations. Forget anything that is wrong or shouldn't be kept.`, `${typeLabel(open.type)}. O que o assistente lembra nas próximas conversas. Esqueça o que estiver errado ou não deveria ser guardado.`)}
        actions={
          <Button
            variant="ghost"
            onClick={() => {
              setOpen(null);
              void subjects.reload();
            }}
          >
            {tr('Back to the list', 'Voltar para a lista')}
          </Button>
        }
      >
        <FactList subject={open} emptyText={tr('Everything was forgotten.', 'Tudo foi esquecido.')} />
      </Section>
    );
  }

  return (
    <Section title={tr('Facts about people', 'Fatos sobre pessoas')} description={tr('What the assistant and the bot saved about customers and team members from past conversations.', 'O que o assistente e o bot guardaram sobre clientes e pessoas da equipe, de conversas anteriores.')}>
      {subjects.error && <Notice tone="error">{subjects.error}</Notice>}
      {subjects.loading && !subjects.data && <Loading />}
      {subjects.data && !subjects.data.length && <Empty title={tr('Nothing saved yet', 'Nada guardado ainda')}>{tr('The bot saves what customers tell it (preferences, context) and the assistant saves how each person likes to work.', 'O bot guarda o que o cliente conta (preferências, contexto) e o assistente guarda como cada pessoa gosta de trabalhar.')}</Empty>}
      {!!subjects.data?.length && (
        <div className="dlf-table-wrap">
          <table className="dlf-table">
            <thead>
              <tr>
                <th scope="col">{tr('About', 'Sobre')}</th>
                <th scope="col">{tr('Type', 'Tipo')}</th>
                <th scope="col" className="dlf-num">
                  {tr('Facts', 'Fatos')}
                </th>
                <th scope="col">{tr('Latest', 'Último')}</th>
              </tr>
            </thead>
            <tbody>
              {subjects.data.map((s) => (
                <tr key={`${s.type}:${s.id}`}>
                  <td>
                    <button type="button" className="dlf-link-button" onClick={() => setOpen(s)}>
                      {s.label ?? s.id}
                    </button>
                  </td>
                  <td>{typeLabel(s.type)}</td>
                  <td className="dlf-num">{s.count}</td>
                  <td>
                    <time dateTime={s.lastAt}>{formatDateTime(s.lastAt, locale)}</time>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

/** As preferências que o assistente guardou sobre quem está usando (cada pessoa vê e apaga as suas). */
export function MyMemory({ subject }: { subject: Pick<FactSubject, 'type' | 'id'> }) {
  const { tr } = useStudio();
  return (
    <Section title={tr('What the assistant remembers about you', 'O que o assistente lembra de você')} description={tr('Preferences you asked it to save. Forget what no longer applies.', 'Preferências que você pediu para ele guardar. Esqueça o que não valer mais.')}>
      <FactList subject={subject} emptyText={tr('Ask the assistant, for example: "remember that I prefer short answers".', 'Peça ao assistente, por exemplo: "lembre que prefiro respostas curtas".')} />
    </Section>
  );
}
