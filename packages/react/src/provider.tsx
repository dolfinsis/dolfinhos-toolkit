import {
  addUserMessage,
  chatStateFromSnapshot,
  createSSEParser,
  initialChatState,
  reduceChatEvent,
  type ChatState,
  type DolfinhosEvent,
  type DolfinhosRequestBody,
  type RunErrorCode,
  type SessionSnapshot,
} from '@dolfinhos/core/protocol';
import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, type ReactNode } from 'react';

type HeadersResolver = HeadersInit | (() => HeadersInit | Promise<HeadersInit>);

export interface DolfinhosProviderProps {
  /** URL do endpoint do Dolfinhos (POST para conversar, GET para histórico). */
  endpoint: string;
  /** Estado atual da tela. É lido no momento de cada envio. */
  context?: Record<string, unknown>;
  /** Cabeçalhos extras (ex.: `Authorization`). Pode ser uma função assíncrona. */
  headers?: HeadersResolver;
  credentials?: RequestCredentials;
  /**
   * Sessão a retomar. Ao mudar, o histórico é carregado do servidor.
   * Combine com `onSessionIdChange` para guardar a sessão (ex.: localStorage).
   */
  sessionId?: string | null;
  onSessionIdChange?: (sessionId: string | null) => void;
  /** Chamado para cada evento recebido (logs, toasts, telemetria). */
  onEvent?: (event: DolfinhosEvent) => void;
  fetch?: typeof fetch;
  children: ReactNode;
}

export interface UseDolfinhosResult {
  messages: ChatState['messages'];
  status: ChatState['status'];
  isStreaming: boolean;
  activeAgent: ChatState['activeAgent'];
  pendingApproval: ChatState['pendingApproval'];
  error: ChatState['error'];
  usage: ChatState['usage'];
  sessionId: string | null;
  /** `true` enquanto o histórico da sessão está sendo carregado. */
  isLoadingHistory: boolean;
  sendMessage(text: string): Promise<void>;
  approveAction(): Promise<void>;
  rejectAction(reason?: string): Promise<void>;
  /** Interrompe a resposta em andamento. */
  stop(): void;
  /** Começa uma conversa nova. */
  reset(): void;
}

type Action =
  | { type: 'event'; event: DolfinhosEvent }
  | { type: 'user'; text: string }
  | { type: 'approval'; }
  | { type: 'load'; snapshot: SessionSnapshot }
  | { type: 'loading'; sessionId: string }
  | { type: 'stream.closed' }
  | { type: 'stopped' }
  | { type: 'reset' };

interface State extends ChatState {
  loadingHistory: boolean;
}

const initialState: State = { ...initialChatState, loadingHistory: false };

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'event':
      return { ...reduceChatEvent(state, action.event), loadingHistory: false };
    case 'user':
      return { ...addUserMessage(state, action.text), loadingHistory: false };
    case 'approval':
      return { ...state, status: 'streaming', error: null };
    case 'load':
      return { ...chatStateFromSnapshot(action.snapshot), loadingHistory: false };
    case 'loading':
      return { ...initialState, sessionId: action.sessionId, loadingHistory: true };
    case 'stream.closed':
      // O servidor sempre termina com run.completed ou run.error; sem eles, caiu a conexão.
      return state.status === 'streaming'
        ? { ...state, status: 'error', error: { code: 'network_error', message: 'A conexão caiu antes do fim da resposta.' } }
        : state;
    case 'stopped':
      return state.status === 'streaming' ? { ...state, status: 'idle' } : state;
    case 'reset':
      return initialState;
  }
}

const DolfinhosContext = createContext<UseDolfinhosResult | null>(null);

/** Para os componentes deste pacote: os eventos ao vivo e leituras com o mesmo login da conversa. */
export const InternalsContext = createContext<{ subscribe(listener: (event: DolfinhosEvent) => void): () => void; get(path: string): Promise<unknown> } | null>(null);

export function DolfinhosProvider(props: DolfinhosProviderProps) {
  const { endpoint, credentials, onSessionIdChange } = props;
  // Com sessão informada pelo host, já nasce "carregando" aquela sessão: assim
  // nada interpreta o estado vazio inicial como "a sessão foi apagada".
  const [state, dispatch] = useReducer(reducer, props.sessionId ?? null, (sessionId: string | null) =>
    sessionId ? { ...initialState, sessionId, loadingHistory: true } : initialState,
  );

  // Valores lidos no momento do envio, sem recriar callbacks a cada render.
  const latest = useRef(props);
  latest.current = props;
  const stateRef = useRef(state);
  stateRef.current = state;
  const abortRef = useRef<AbortController | null>(null);
  // Trava síncrona: dois cliques no mesmo tick não podem gerar dois POSTs.
  const busyRef = useRef(false);
  const listeners = useRef(new Set<(event: DolfinhosEvent) => void>());

  const resolveHeaders = useCallback(async (): Promise<Headers> => {
    const extra = latest.current.headers;
    return new Headers(typeof extra === 'function' ? await extra() : extra);
  }, []);

  const emit = useCallback((event: DolfinhosEvent) => {
    dispatch({ type: 'event', event });
    latest.current.onEvent?.(event);
    for (const listener of listeners.current) listener(event);
  }, []);

  const internals = useMemo(
    () => ({
      subscribe(listener: (event: DolfinhosEvent) => void) {
        listeners.current.add(listener);
        return () => void listeners.current.delete(listener);
      },
      async get(path: string): Promise<unknown> {
        const response = await (latest.current.fetch ?? fetch)(endpoint + path, { headers: await resolveHeaders(), ...(credentials ? { credentials } : {}) });
        if (!response.ok) throw new Error(`Falha HTTP ${response.status}.`);
        return response.json();
      },
    }),
    [endpoint, credentials, resolveHeaders],
  );

  const fail = useCallback(
    (code: RunErrorCode, message: string) => emit({ type: 'run.error', code, message }),
    [emit],
  );

  const post = useCallback(
    async (body: DolfinhosRequestBody) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const fetchImpl = latest.current.fetch ?? fetch;
      try {
        const headers = await resolveHeaders();
        headers.set('content-type', 'application/json');
        headers.set('accept', 'text/event-stream');
        const response = await fetchImpl(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: controller.signal,
          ...(credentials ? { credentials } : {}),
        });
        if (!response.ok || !response.body) {
          const payload = (await response.json().catch(() => null)) as { error?: { code?: RunErrorCode; message?: string } } | null;
          if (abortRef.current === controller) fail(payload?.error?.code ?? 'internal_error', payload?.error?.message ?? `Falha HTTP ${response.status}.`);
          return;
        }
        // Eventos de um stream que já foi substituído (troca de sessão) são descartados.
        const parser = createSSEParser((event) => {
          if (abortRef.current === controller) emit(event);
        });
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          parser.feed(decoder.decode(value, { stream: true }));
        }
        parser.end();
        if (abortRef.current === controller) dispatch({ type: 'stream.closed' });
      } catch (error) {
        if (controller.signal.aborted) {
          dispatch({ type: 'stopped' });
        } else if (abortRef.current === controller) {
          fail('network_error', error instanceof Error ? error.message : 'Falha de rede.');
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          busyRef.current = false;
        }
      }
    },
    [endpoint, credentials, emit, fail, resolveHeaders],
  );

  const sendMessage = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || busyRef.current || stateRef.current.loadingHistory) return;
      busyRef.current = true;
      dispatch({ type: 'user', text: trimmed });
      await post({
        ...(stateRef.current.sessionId ? { sessionId: stateRef.current.sessionId } : {}),
        message: trimmed,
        context: latest.current.context ?? {},
      });
    },
    [post],
  );

  const decide = useCallback(
    async (approved: boolean, reason?: string) => {
      const { pendingApproval, sessionId, loadingHistory } = stateRef.current;
      if (!pendingApproval || !sessionId || busyRef.current || loadingHistory) return;
      busyRef.current = true;
      dispatch({ type: 'approval' });
      await post({
        sessionId,
        approval: { executionId: pendingApproval.executionId, approved, ...(reason ? { reason } : {}) },
        context: latest.current.context ?? {},
      });
    },
    [post],
  );

  const stop = useCallback(() => abortRef.current?.abort(), []);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    busyRef.current = false;
    dispatch({ type: 'reset' });
  }, []);

  // Avisa o host quando o servidor cria (ou o reset apaga) a sessão.
  const reportedSession = useRef<string | null>(props.sessionId ?? null);
  useEffect(() => {
    if (state.loadingHistory || reportedSession.current === state.sessionId) return;
    reportedSession.current = state.sessionId;
    onSessionIdChange?.(state.sessionId);
  }, [state.sessionId, state.loadingHistory, onSessionIdChange]);

  // Retoma a sessão indicada pelo host.
  useEffect(() => {
    const target = props.sessionId;
    // Pula só se a sessão já está carregada; um carregamento interrompido recomeça.
    if (!target || (target === stateRef.current.sessionId && !stateRef.current.loadingHistory)) return;
    reportedSession.current = target;
    // A resposta em andamento é de outra conversa: corta antes de carregar esta.
    abortRef.current?.abort();
    abortRef.current = null;
    busyRef.current = false;
    dispatch({ type: 'loading', sessionId: target });
    const controller = new AbortController();
    void (async () => {
      try {
        const url = new URL(endpoint, globalThis.location?.href ?? 'http://localhost');
        url.searchParams.set('sessionId', target);
        const fetchImpl = latest.current.fetch ?? fetch;
        const response = await fetchImpl(url.toString(), {
          headers: await resolveHeaders(),
          signal: controller.signal,
          ...(credentials ? { credentials } : {}),
        });
        if (response.status === 404) {
          dispatch({ type: 'reset' });
          return;
        }
        if (!response.ok) throw new Error(`Falha HTTP ${response.status}.`);
        dispatch({ type: 'load', snapshot: (await response.json()) as SessionSnapshot });
      } catch (error) {
        if (!controller.signal.aborted) fail('network_error', error instanceof Error ? error.message : 'Falha de rede.');
      }
    })();
    return () => controller.abort();
  }, [props.sessionId, endpoint, credentials, resolveHeaders, fail]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const value = useMemo<UseDolfinhosResult>(
    () => ({
      messages: state.messages,
      status: state.status,
      isStreaming: state.status === 'streaming',
      activeAgent: state.activeAgent,
      pendingApproval: state.pendingApproval,
      error: state.error,
      usage: state.usage,
      sessionId: state.sessionId,
      isLoadingHistory: state.loadingHistory,
      sendMessage,
      approveAction: () => decide(true),
      rejectAction: (reason?: string) => decide(false, reason),
      stop,
      reset,
    }),
    [state, sendMessage, decide, stop, reset],
  );

  return (
    <InternalsContext.Provider value={internals}>
      <DolfinhosContext.Provider value={value}>{props.children}</DolfinhosContext.Provider>
    </InternalsContext.Provider>
  );
}

export function useDolfinhos(): UseDolfinhosResult {
  const value = useContext(DolfinhosContext);
  if (!value) throw new Error('useDolfinhos() precisa estar dentro de <DolfinhosProvider>.');
  return value;
}
