import { ArtifactView, DolfinhosProvider, useDolfinhos, type TranscriptMessage, type TranscriptToolCall } from '@dolfinhos/react';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { locale, tr } from './lang.js';

const SESSION_KEY = 'dolfinhos.studio.session';

const TOOL_STATUS: Record<string, string> = {
  queued: tr('queued', 'na fila'),
  running: tr('running', 'rodando'),
  awaiting_approval: tr('waiting for approval', 'esperando aprovação'),
  success: tr('done', 'feito'),
  error: tr('failed', 'falhou'),
  rejected: tr('rejected', 'recusada'),
};

/** Conversa de teste com o assistente, com as mesmas regras e aprovações do painel da aplicação. */
export function Chat({ endpoint, headers, fetch }: { endpoint: string; headers: () => Record<string, string>; fetch: typeof globalThis.fetch }) {
  const [sessionId, setSessionId] = useState<string | null>(() => sessionStorage.getItem(SESSION_KEY));
  return (
    <DolfinhosProvider
      endpoint={endpoint}
      headers={headers}
      fetch={fetch}
      credentials="same-origin"
      sessionId={sessionId}
      onSessionIdChange={(id) => {
        setSessionId(id);
        if (id) sessionStorage.setItem(SESSION_KEY, id);
        else sessionStorage.removeItem(SESSION_KEY);
      }}
    >
      <Conversation />
    </DolfinhosProvider>
  );
}

function Conversation() {
  const chat = useDolfinhos();
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const busy = chat.status === 'streaming';

  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'end' });
  }, [chat.messages, chat.pendingApproval, chat.status]);

  const send = (e?: FormEvent) => {
    e?.preventDefault();
    const message = text.trim();
    if (!message || busy || chat.pendingApproval) return;
    setText('');
    void chat.sendMessage(message);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) send(e);
  };

  return (
    <section className="chat" aria-label={tr('Conversation with the assistant', 'Conversa com o assistente')}>
      <div className="chat-head">
        <p className="dlf-muted">{tr('Try the assistant like anyone on the team: it follows the same rules and asks for the same approvals.', 'Teste o assistente como qualquer pessoa da equipe: ele segue as mesmas regras e pede as mesmas aprovações.')}</p>
        {chat.messages.length > 0 && (
          <button
            type="button"
            className="dlf-button dlf-button--ghost"
            disabled={busy}
            onClick={() => {
              chat.reset();
              input.current?.focus();
            }}
          >
            {tr('New conversation', 'Nova conversa')}
          </button>
        )}
      </div>

      <div className="chat-log" aria-live="polite" aria-busy={busy}>
        {chat.isLoadingHistory && <p className="dlf-muted" role="status">{tr('Loading the conversation…', 'Carregando a conversa…')}</p>}
        {!chat.isLoadingHistory && chat.messages.length === 0 && (
          <div className="dlf-empty">
            <p className="dlf-empty-title">{tr('Ask for something the application does', 'Peça algo que a aplicação faz')}</p>
            <p className="dlf-muted">{tr('E.g. “who are the 5 most recent customers?” or “create a task for tomorrow”. Reads run right away; changes ask for your approval.', 'Ex.: “quais são os 5 clientes mais recentes?” ou “crie uma tarefa para amanhã”. Consultas rodam direto; alterações pedem a sua aprovação.')}</p>
          </div>
        )}
        {chat.messages.map((m) => (
          <Message key={m.id} message={m} />
        ))}
        {busy && (
          <p className="dlf-muted chat-thinking" role="status">
            {chat.activeAgent?.name ?? tr('Assistant', 'Assistente')} {tr('is working…', 'está trabalhando…')}
          </p>
        )}
        {chat.pendingApproval && (
          <div className="chat-approval" role="group" aria-label={tr('Pending approval', 'Aprovação pendente')}>
            <p className="chat-approval-title">{tr('Approve “', 'Aprovar “')}{chat.pendingApproval.title ?? chat.pendingApproval.toolName}”?</p>
            {chat.pendingApproval.summary ? (
              <p className="chat-approval-summary">{chat.pendingApproval.summary}</p>
            ) : (
              <pre className="chat-args">{JSON.stringify(chat.pendingApproval.args, null, 2)}</pre>
            )}
            <div className="dlf-actions">
              <button type="button" className="dlf-button dlf-button--primary" onClick={() => void chat.approveAction()}>
                {tr('Approve', 'Aprovar')}
              </button>
              <button type="button" className="dlf-button dlf-button--secondary" onClick={() => void chat.rejectAction()}>
                {tr('Reject', 'Recusar')}
              </button>
            </div>
          </div>
        )}
        {chat.error && chat.status === 'error' && (
          <p className="dlf-notice dlf-notice--error" role="alert">
            {chat.error.message}
          </p>
        )}
        <div ref={end} />
      </div>

      <form className="chat-form" onSubmit={send}>
        <label className="dlf-sr-only" htmlFor="chat-input">
          {tr('Message to the assistant', 'Mensagem para o assistente')}
        </label>
        <textarea
          id="chat-input"
          ref={input}
          className="dlf-textarea"
          rows={2}
          value={text}
          placeholder={chat.pendingApproval ? tr('Approve or reject the action above to continue.', 'Aprove ou recuse a ação acima para continuar.') : tr('Write a request…', 'Escreva um pedido…')}
          disabled={Boolean(chat.pendingApproval)}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {busy ? (
          <button type="button" className="dlf-button dlf-button--secondary" onClick={chat.stop}>
            {tr('Stop', 'Parar')}
          </button>
        ) : (
          <button type="submit" className="dlf-button dlf-button--primary" disabled={!text.trim() || Boolean(chat.pendingApproval)}>
            {tr('Send', 'Enviar')}
          </button>
        )}
      </form>
    </section>
  );
}

function Message({ message }: { message: TranscriptMessage }) {
  if (message.role === 'user') return <p className="chat-msg chat-msg--user">{message.text}</p>;
  return (
    <div className="chat-msg chat-msg--assistant">
      <span className="chat-agent">{message.agentName ?? tr('Assistant', 'Assistente')}</span>
      {message.tools.length > 0 && (
        <ul className="chat-tools">
          {message.tools.map((t) => (
            <Tool key={t.toolCallId} tool={t} />
          ))}
        </ul>
      )}
      {message.text && <p className="chat-text">{message.text}</p>}
    </div>
  );
}

function Tool({ tool }: { tool: TranscriptToolCall }) {
  const failed = tool.status === 'error' || tool.status === 'rejected';
  const error = failed ? (tool.output as { error?: unknown; reason?: unknown } | undefined) : undefined;
  const detail = typeof error?.error === 'string' ? error.error : typeof error?.reason === 'string' ? error.reason : null;
  return (
    <li className={failed ? 'chat-tool chat-tool--failed' : 'chat-tool'}>
      <span>
        {tool.title ?? tool.toolName} · <span className="dlf-muted">{TOOL_STATUS[tool.status] ?? tool.status}</span>
      </span>
      {detail && <span className="chat-tool-error">{detail}</span>}
      {tool.artifact && <ArtifactView artifact={tool.artifact} locale={locale} />}
    </li>
  );
}
