import { useId, useState } from 'react';
import { useResource, useStudio, type Audience, type KnowledgeDoc, type KnowledgeHit } from './api.js';
import { Badge, Button, Empty, Field, formatDateTime, Loading, Notice, Section } from './ui.js';

interface Draft {
  id?: string;
  title: string;
  content: string;
  audience: Audience;
  /** Mantidas como estão (a tela ainda não edita tags). */
  tags: string[];
}

/** Documentos que o assistente e o bot consultam: perguntas frequentes, políticas, explicações. */
export function KnowledgeBase() {
  const { client, locale } = useStudio();
  const ids = useId();
  const docs = useResource(() => client.knowledge(), [client]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [query, setQuery] = useState('');
  const [queryAudience, setQueryAudience] = useState<Audience>('all');
  const [hits, setHits] = useState<KnowledgeHit[] | null>(null);
  const [searching, setSearching] = useState(false);

  async function save() {
    if (!draft) return;
    setSaving('form');
    setMessage(null);
    try {
      await client.saveKnowledge({ ...(draft.id ? { id: draft.id } : {}), title: draft.title.trim(), content: draft.content.trim(), audience: draft.audience, tags: draft.tags });
      setDraft(null);
      setMessage({ tone: 'success', text: 'Documento salvo. O assistente já consulta a versão nova.' });
      await docs.reload();
    } catch (e) {
      setMessage({ tone: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setSaving(null);
    }
  }

  async function remove(doc: KnowledgeDoc) {
    if (!window.confirm(`Excluir o documento “${doc.title}”? O assistente deixa de consultá-lo.`)) return;
    setSaving(doc.id);
    setMessage(null);
    try {
      await client.removeKnowledge(doc.id);
      setMessage({ tone: 'success', text: 'Documento excluído.' });
      await docs.reload();
    } catch (e) {
      setMessage({ tone: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setSaving(null);
    }
  }

  async function search() {
    if (!query.trim()) return;
    setSearching(true);
    try {
      setHits(await client.searchKnowledge(query.trim(), queryAudience));
    } catch (e) {
      setMessage({ tone: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setSearching(false);
    }
  }

  return (
    <div className="dlf-stack">
      <Section
        title="Base de conhecimento"
        description="O que o assistente e o bot consultam antes de responder: perguntas frequentes, políticas, explicações de produtos. Documentos internos nunca chegam ao bot de atendimento."
        actions={
          !draft && (
            <Button onClick={() => setDraft({ title: '', content: '', audience: 'internal', tags: [] })} disabled={!!saving}>
              Novo documento
            </Button>
          )
        }
      >
        {message && <Notice tone={message.tone}>{message.text}</Notice>}
        {docs.error && <Notice tone="error">{docs.error}</Notice>}
        {docs.loading && !docs.data && <Loading />}
        {docs.data && !docs.data.length && !draft && <Empty title="Nenhum documento">Comece pelas perguntas que os clientes mais fazem e pela política de trocas e pagamentos.</Empty>}
        {!!docs.data?.length && (
          <ul className="dlf-list">
            {docs.data.map((doc) => (
              <li key={doc.id} className="dlf-item">
                <div className="dlf-item-row">
                  <div style={{ minWidth: 0 }}>
                    <p className="dlf-item-title">{doc.title}</p>
                    <p className="dlf-item-meta">
                      {doc.content.length.toLocaleString(locale)} caracteres · atualizado em <time dateTime={doc.updatedAt}>{formatDateTime(doc.updatedAt, locale)}</time>
                    </p>
                  </div>
                  <div className="dlf-actions">
                    {doc.audience === 'all' ? <Badge tone="accent">Equipe e clientes</Badge> : <Badge>Só a equipe</Badge>}
                    <Button variant="ghost" disabled={!!saving} onClick={() => setDraft({ id: doc.id, title: doc.title, content: doc.content, audience: doc.audience, tags: doc.tags })}>
                      Editar
                    </Button>
                    <Button variant="ghost" loading={saving === doc.id} disabled={!!saving} onClick={() => remove(doc)}>
                      Excluir
                    </Button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {draft && (
          <form
            className="dlf-form"
            aria-label={draft.id ? 'Editar documento' : 'Novo documento'}
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <Field label="Título" htmlFor={`${ids}-titulo`}>
              <input id={`${ids}-titulo`} className="dlf-input" required maxLength={200} autoComplete="off" placeholder="Ex.: Política de trocas…" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
            </Field>
            <Field label="Conteúdo" htmlFor={`${ids}-conteudo`} hint="Texto simples. Separe assuntos em parágrafos: a busca devolve o trecho mais relevante.">
              <textarea id={`${ids}-conteudo`} className="dlf-textarea" required rows={12} maxLength={100_000} value={draft.content} onChange={(e) => setDraft({ ...draft, content: e.target.value })} />
            </Field>
            <fieldset className="dlf-field" style={{ border: 0, padding: 0, margin: 0 }}>
              <legend className="dlf-label">Quem pode ler</legend>
              <label className="dlf-choice">
                <input type="radio" name={`${ids}-publico`} checked={draft.audience === 'internal'} onChange={() => setDraft({ ...draft, audience: 'internal' })} />
                <span>
                  Só a equipe <span className="dlf-muted">(o assistente do painel)</span>
                </span>
              </label>
              <label className="dlf-choice">
                <input type="radio" name={`${ids}-publico`} checked={draft.audience === 'all'} onChange={() => setDraft({ ...draft, audience: 'all' })} />
                <span>
                  Equipe e clientes <span className="dlf-muted">(o bot de atendimento também usa nas respostas)</span>
                </span>
              </label>
            </fieldset>
            <div className="dlf-actions">
              <Button type="submit" variant="primary" loading={saving === 'form'} disabled={!draft.title.trim() || !draft.content.trim()}>
                Salvar documento
              </Button>
              <Button variant="ghost" onClick={() => setDraft(null)}>
                Cancelar
              </Button>
            </div>
          </form>
        )}
      </Section>

      <Section title="Testar a busca" description="Veja o que o assistente encontra para uma pergunta.">
        <form
          className="dlf-row"
          style={{ alignItems: 'end' }}
          onSubmit={(e) => {
            e.preventDefault();
            void search();
          }}
        >
          <Field label="Pergunta" htmlFor={`${ids}-busca`}>
            <input id={`${ids}-busca`} className="dlf-input" type="search" autoComplete="off" maxLength={300} placeholder="Ex.: qual o prazo para trocar?…" value={query} onChange={(e) => setQuery(e.target.value)} />
          </Field>
          <Field label="Como" htmlFor={`${ids}-como`}>
            <select id={`${ids}-como`} className="dlf-select" value={queryAudience} onChange={(e) => setQueryAudience(e.target.value as Audience)}>
              <option value="all">O bot de atendimento veria</option>
              <option value="internal">O assistente da equipe veria</option>
            </select>
          </Field>
          <div>
            <Button type="submit" loading={searching} disabled={!query.trim()}>
              Buscar
            </Button>
          </div>
        </form>
        {hits && !hits.length && <Empty title="Nada encontrado">Nesse caso o assistente diz que vai verificar, em vez de inventar.</Empty>}
        {!!hits?.length && (
          <ul className="dlf-list" aria-live="polite">
            {hits.map((h) => (
              <li key={h.docId} className="dlf-item">
                <p className="dlf-item-title">{h.title}</p>
                <p className="dlf-item-meta dlf-measure" style={{ whiteSpace: 'pre-line' }}>
                  {h.excerpt.length > 600 ? `${h.excerpt.slice(0, 600)}…` : h.excerpt}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
