import type { DolfinhosEvent } from '@dolfinhos/core/protocol';
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ArtifactView } from './artifact.js';
import { InternalsContext, useDolfinhos } from './provider.js';
import { openStage, type StageOperator } from './stage.js';

export interface DolfinhosAssistantProps {
  /**
   * Onde o campo fica. `button` (padrão) é um botão no canto, que abre o campo; `bottom` flutua embaixo, no centro.
   * `top` e `sidebar` ocupam o lugar da página em que o componente foi posto.
   */
  placement?: 'button' | 'bottom' | 'top' | 'sidebar';
  /** Uma ação mudou os dados da aplicação: recarregue-os aqui. Se devolver uma promise, o dolfinho espera por ela. */
  onDataChange?: () => unknown;
  /** Pedidos prontos, mostrados quando a pessoa entra no campo. */
  suggestions?: string[];
  /** Padrão: o idioma do navegador. Há textos em inglês e português. */
  locale?: string;
}

const TEXTS = {
  en: { open: 'Talk to the assistant', close: 'Close', field: 'Request to the assistant', placeholder: 'Ask for anything', short: 'Ask', send: 'Send', stop: 'Stop', needs: 'Needs your approval', who: (n: string) => `${n} needs your approval`, no: 'Not now', yes: 'Go ahead', ask: 'May I go ahead?', team: 'Gathering the team', thinking: 'Looking into it' },
  pt: { open: 'Falar com o assistente', close: 'Fechar', field: 'Pedido para o assistente', placeholder: 'Peça alguma coisa', short: 'Peça algo', send: 'Enviar', stop: 'Parar', needs: 'Precisa da sua aprovação', who: (n: string) => `${n} precisa da sua aprovação`, no: 'Agora não', yes: 'Pode ir', ask: 'Posso seguir?', team: 'Reunindo a equipe', thinking: 'Já vejo isso' },
};
/** O modelo escreve em Markdown; do que ele usa em respostas curtas, só o negrito atrapalha a leitura. */
const bold = (text: string) => text.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part));
const never = () => () => {};
/** Passos que só interessam ao assistente. */
const SILENT = /^(concluir_tarefa|buscar_capacidades)$/;
const TEAM = /^(acionar_operador|delegar_tarefa|propor_)/;

/** Campo do assistente com o dolfinho, que vai até os itens marcados com `data-dolfinhos` e mostra o que faz neles. */
export function DolfinhosAssistant({ placement = 'button', onDataChange, suggestions = [], locale }: DolfinhosAssistantProps) {
  const chat = useDolfinhos();
  const internals = useContext(InternalsContext)!;
  // No servidor sai em inglês; o navegador troca depois de hidratar.
  const browser = useSyncExternalStore(never, () => navigator.language, () => 'en-US');
  const lang = locale ?? browser;
  const t = lang.toLowerCase().startsWith('pt') ? TEXTS.pt : TEXTS.en;

  const home = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const stage = useRef<ReturnType<typeof openStage> | null>(null);
  const asked = useRef<string | null>(null);
  const latest = useRef({ onDataChange, t });
  latest.current = { onDataChange, t };
  const [who, setWho] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  // O histórico retomado não abre o balão sozinho: só a conversa de agora.
  const [hidden, setHidden] = useState(true);

  const idle = chat.status === 'idle' || chat.status === 'error';
  const closed = placement === 'button' && !open;

  useEffect(() => {
    let operators: StageOperator[] | null = null;
    asked.current = null;
    const current = openStage({
      home: () => home.current,
      dialog: () => dialog.current,
      onChange: () => latest.current.onDataChange?.(),
      onAsk: setWho,
      askLabel: () => latest.current.t.needs,
      operator: (id) => operators?.find((o) => o.id === id),
    });
    stage.current = current;
    const unsubscribe = internals.subscribe((event: DolfinhosEvent) => {
      if (event.type === 'run.started' && !operators) {
        operators = [];
        // Função e cor de cada um. Sem a lista, a equipe aparece só com o nome.
        void internals.get('/operators').then((list) => { operators = Array.isArray(list) ? list : []; }, () => { operators = null; });
      }
      if (event.type === 'tool.approval_required') asked.current = event.executionId;
      current.event(event);
    });
    return () => {
      unsubscribe();
      current.close();
      stage.current = null;
    };
  }, [internals]);

  // Vale também para interrupção e queda de conexão, que não têm evento.
  useEffect(() => {
    if (idle) stage.current?.end();
    else setHidden(false);
  }, [idle, chat.status]);

  // Aprovação que já estava aberta quando a tela carregou.
  const { pendingApproval } = chat;
  useEffect(() => {
    if (!pendingApproval || asked.current === pendingApproval.executionId) return;
    asked.current = pendingApproval.executionId;
    stage.current?.event({ type: 'tool.approval_required', ...pendingApproval });
  }, [pendingApproval, internals]);

  useEffect(() => stage.current?.settle(), [placement, open]);

  // Abrir leva o foco ao campo; fechar o devolve ao botão.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current === open) return;
    wasOpen.current = open;
    home.current?.querySelector<HTMLElement>(open ? 'input' : 'button')?.focus({ preventScroll: true });
  }, [open]);

  const pending = who !== null ? pendingApproval : null;
  useEffect(() => {
    if (!pending) return;
    // Camada do topo do navegador: nenhum pai com `transform` ou `overflow` tira a janela do lugar.
    dialog.current?.showPopover?.();
    dialog.current?.focus({ preventScroll: true });
  }, [pending]);
  const decide = (yes: boolean) => {
    setWho(null);
    void (yes ? chat.approveAction() : chat.rejectAction());
  };

  const send = (message: string) => {
    if (!message.trim() || !idle) return;
    setText('');
    setOpen(false);
    void chat.sendMessage(message);
  };

  const answer = chat.messages.slice(chat.messages.findLastIndex((m) => m.role === 'user') + 1);
  const step = answer.at(-1)?.tools.at(-1);
  const doing = !step || SILENT.test(step.toolName) ? t.thinking : TEAM.test(step.toolName) ? t.team : `${chat.activeAgent?.operatorId && chat.activeAgent.operatorId !== 'chefe' ? `${chat.activeAgent.name}: ` : ''}${step.title ?? step.toolName}`;
  const said = chat.error?.message ?? (chat.status === 'awaiting_approval' ? t.ask : chat.isStreaming ? `${doing}…` : answer.findLast((m) => m.text)?.text);
  const artifacts = idle ? answer.flatMap((m) => m.tools.flatMap((tool) => (tool.artifact ? [tool.artifact] : []))) : [];

  return (
    <div className={`dlf dlf-assistant dlf-at-${placement}`}>
      <div className="dlf-over">
        {!hidden && (closed || placement !== 'button') && (said || artifacts.length > 0) && (
          <div className="dlf-said">
            <div role="status">
              {said && bold(said)}
              {artifacts.map((artifact, i) => <ArtifactView key={i} artifact={artifact} locale={lang} className="dlf-said-artifact" />)}
            </div>
            {idle && <button type="button" aria-label={t.close} onClick={() => setHidden(true)}>×</button>}
          </div>
        )}
        {!closed && idle && suggestions.length > 0 && (
          // Sem tirar o foco do campo: ao perdê-lo, as sugestões somem antes do clique.
          <div className="dlf-suggestions" onMouseDown={(e) => e.preventDefault()}>
            {suggestions.map((s) => <button key={s} type="button" onClick={() => send(s)}>{s}</button>)}
          </div>
        )}
      </div>
      <div ref={home} className="dlf-home">
        {closed ? (
          <button type="button" className="dlf-open dlf-spot" aria-label={t.open} onClick={() => setOpen(true)} />
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); send(text); }} onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}>
            {placement === 'button' ? <button type="button" className="dlf-spot" aria-label={t.close} onClick={() => setOpen(false)} /> : <span className="dlf-spot" />}
            <input aria-label={t.field} placeholder={placement === 'sidebar' ? t.short : t.placeholder} value={text} onChange={(e) => setText(e.target.value)} />
            {chat.isStreaming ? (
              <button type="button" className="dlf-send" aria-label={t.stop} onClick={chat.stop}>■</button>
            ) : (
              <button type="submit" className="dlf-send" aria-label={t.send} disabled={!idle || !text.trim()}>↑</button>
            )}
          </form>
        )}
      </div>
      {pending && (
        <div ref={dialog} popover="manual" className="dlf-ask" role="dialog" aria-label={pending.title ?? pending.toolName} tabIndex={-1}>
          <p className="dlf-ask-who">{who ? t.who(who) : t.needs}</p>
          <p className="dlf-ask-title">{pending.title ?? pending.toolName}</p>
          <p className="dlf-ask-text">{pending.summary ?? pending.description}</p>
          <div>
            <button type="button" onClick={() => decide(false)}>{t.no}</button>
            <button type="button" className="dlf-yes" onClick={() => decide(true)}>{t.yes}</button>
          </div>
        </div>
      )}
    </div>
  );
}
