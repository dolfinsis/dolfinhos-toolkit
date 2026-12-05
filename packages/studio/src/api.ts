import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { AvatarSpec } from '@dolfinhos/avatar';
import type { Artifact } from '@dolfinhos/react';

// Tipos do que as rotas `/dolfinhos/*` devolvem. Ficam aqui (e não importados do
// core) para o frontend não precisar instalar o core nem o AI SDK.

export type Mode = 'auto' | 'ask' | 'deny';
export type Kind = 'read' | 'create' | 'update' | 'delete' | 'action' | 'send';
export type Risk = 'low' | 'medium' | 'high';

export interface Actor {
  type: 'user' | 'service';
  id: string;
  name?: string;
  roles?: string[];
}

export interface Rule {
  id?: string;
  description?: string;
  match?: {
    capability?: string | string[];
    kind?: Kind | Kind[];
    risk?: Risk | Risk[];
    tag?: string | string[];
    entity?: string | string[];
    channel?: string | string[];
    actorType?: 'user' | 'service';
    role?: string | string[];
  };
  mode: Mode;
  reason?: string;
}

export interface Automation {
  id: string;
  event: string;
  instruction: string;
  enabled?: boolean;
  description?: string;
}

/** Tarefa recorrente: no horário (cron de 5 campos, no fuso), o assistente ou um operador faz o que a instrução pede. */
export interface Schedule {
  id: string;
  cron: string;
  timeZone?: string;
  instruction: string;
  operator?: string;
  enabled?: boolean;
  description?: string;
  /** Guarda o resultado na aba Relatórios. */
  report?: boolean;
}

/** Resultado guardado de uma tarefa da agenda marcada como relatório. */
export interface ScheduledReport {
  id: string;
  scheduleId: string;
  title: string;
  at: string;
  status: 'completed' | 'awaiting_approval' | 'failed';
  text: string;
  artifacts: Artifact[];
  sessionId: string;
  error?: string;
}

export interface Settings {
  rules: Rule[];
  instructions?: string;
  automations?: Automation[];
  schedules?: Schedule[];
  budget?: { monthly: number };
  updatedAt?: string;
  updatedBy?: string;
}

export interface Capability {
  name: string;
  title?: string;
  description: string;
  kind: Kind;
  risk: Risk;
  tags: string[];
  entity?: string;
}

export type OperatorStatus = 'active' | 'paused' | 'proposed' | 'archived';

export interface OperatorSelector {
  names?: string[];
  kinds?: Kind[];
  tags?: string[];
  entities?: string[];
  exclude?: string[];
}

export type TaskStatus = 'open' | 'doing' | 'waiting' | 'done' | 'cancelled';
export interface TaskAssignee {
  type: 'operator' | 'user';
  id: string;
  label?: string;
}
export interface BoardTask {
  id: string;
  title: string;
  description?: string;
  status: TaskStatus;
  assignee: TaskAssignee | null;
  parentId: string | null;
  dueAt: string | null;
  nextCheckAt: string | null;
  checkpoint?: string;
  notes: Array<{ at: string; by: string; text: string }>;
  runs: number;
  createdBy: { type: string; id: string; name?: string } | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}
/** Cria (sem `id`) ou muda (com `id` e `version`). `note` vira um relato. */
export interface TaskDraft {
  id?: string;
  version?: number;
  title?: string;
  description?: string;
  status?: Exclude<TaskStatus, 'doing'>;
  assignee?: TaskAssignee | null;
  parentId?: string | null;
  dueAt?: string | null;
  note?: string;
}

export interface Operator {
  id: string;
  name: string;
  role: string;
  description?: string;
  persona?: string;
  avatar: AvatarSpec;
  capabilities: OperatorSelector[];
  restrictions: string[];
  /** Freios de uso (sem eles, valem só os da empresa). */
  limits?: { actionsPerRun?: number; callsPerMinute?: number; dailyCost?: number };
  status: OperatorStatus;
  createdBy: { type: 'user' | 'operator' | 'system'; id: string };
  reason?: string;
  updatedBy?: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export type OperatorDraft = Pick<Operator, 'name' | 'role' | 'avatar' | 'capabilities' | 'restrictions'> &
  Partial<Pick<Operator, 'id' | 'version' | 'description' | 'persona' | 'status' | 'limits'>>;

export interface EventInfo {
  name: string;
  description: string;
}

export interface PendingApproval {
  executionId: string;
  toolName: string;
  title?: string;
  summary?: string;
  description?: string;
  args: unknown;
}

export interface ApprovalItem {
  sessionId: string;
  pod: string;
  actor: Actor | null;
  channel: string | null;
  meta: Record<string, unknown> | null;
  pendingApproval: PendingApproval;
  updatedAt: string;
}

export interface AuditRecord {
  id: string;
  at: string;
  actor: Actor | null;
  channel: string | null;
  sessionId: string;
  capability: string;
  kind: Kind;
  risk: Risk;
  input: unknown;
  decision: 'auto' | 'approved' | 'rejected' | 'denied' | 'failed';
  rule?: string;
  status: 'success' | 'error' | 'rejected' | 'denied';
  error?: string;
  decidedBy?: Actor;
}

export interface UsageTotals {
  runs: number;
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  cost: number;
  unpricedCalls: number;
}

export interface UsageSummary {
  total: UsageTotals;
  byDay: Array<UsageTotals & { day: string }>;
  byModel: Array<UsageTotals & { model: string }>;
  byChannel: Array<UsageTotals & { channel: string }>;
  currency: string | null;
  budget: { monthly: number } | null;
}

/** O que mudou nas ações da aplicação numa subida (`GET /capabilities/changes`). */
export interface CatalogDiff {
  at: string;
  added: string[];
  removed: string[];
  changed: Array<{ name: string; fields: Array<'kind' | 'risk' | 'parameters'>; before: { kind: string; risk: string }; after: { kind: string; risk: string } }>;
}

/** Operador que perdeu ações: nenhuma combina mais (`empty`) ou ações citadas pelo nome sumiram. */
export interface OperatorCatalogIssue {
  operatorId: string;
  empty: boolean;
  missing: string[];
}

/** Números de um operador no período (`GET /operators/stats`). */
export interface OperatorStats {
  operatorId: string;
  name: string;
  role: string;
  status: OperatorStatus;
  actions: number;
  auto: number;
  approved: number;
  rejected: number;
  denied: number;
  errors: number;
  usage: Omit<UsageTotals, 'runs'>;
  tasksDone: number;
  avgTaskMs: number | null;
}

export type Audience = 'all' | 'internal';

export interface KnowledgeDoc {
  id: string;
  title: string;
  content: string;
  audience: Audience;
  tags: string[];
  updatedAt: string;
  updatedBy?: string;
}

export interface KnowledgeHit {
  docId: string;
  title: string;
  excerpt: string;
  score: number;
}

export interface FactSubject {
  type: string;
  id: string;
  label?: string;
}

export interface Fact {
  id: string;
  subject: FactSubject;
  text: string;
  createdAt: string;
  createdBy: Actor | null;
}

export type MemoryKind = 'procedure' | 'restriction' | 'preference' | 'episode';

/** Procedimento, restrição, preferência ou episódio da memória da equipe. */
export interface MemoryItem {
  id: string;
  kind: MemoryKind;
  /** `tenant` (id vazio) é a empresa toda; ou `operator`, `user`, `contact`. */
  scope: { type: string; id: string; label?: string };
  audience: Audience;
  title: string;
  text: string;
  status: 'proposed' | 'active';
  /** Só restrições da empresa: o que fica bloqueado de verdade. */
  deny?: { capability?: string | string[]; tag?: string | string[]; kind?: Kind | Kind[]; channel?: string | string[] };
  expiresAt: string | null;
  reason?: string;
  createdAt: string;
  updatedAt: string;
  createdBy: { type: string; id: string; name?: string } | null;
  reviewedBy?: string;
}

export type MemoryItemDraft = Partial<Pick<MemoryItem, 'id' | 'scope' | 'status' | 'deny' | 'reason'>> & Pick<MemoryItem, 'kind' | 'title' | 'text' | 'audience' | 'expiresAt'>;

export interface ConnectorField {
  name: string;
  label: string;
  secret?: boolean;
  optional?: boolean;
  placeholder?: string;
  help?: string;
  options?: Array<{ value: string; label: string }>;
}

/** Conector que a empresa pode ligar (WhatsApp, e-mail…). Segredos chegam só pelo final (`••••1234`). */
export interface Connector {
  id: string;
  label: string;
  description: string;
  helpUrl?: string;
  fields: ConnectorField[];
  /** `off`: nunca configurado; `on`: ligado; `paused`: configurado e desligado. */
  status: 'off' | 'on' | 'paused';
  values: Record<string, string>;
  actions: Array<{ name: string; title: string }>;
  updatedAt?: string;
  /**
   * Também recebe mensagens. `path` é o webhook (relativo ao endpoint) ou `null`
   * quando o servidor lê a caixa sozinho; em `steps`, `{url}` vira o endereço completo.
   */
  inbound?: { kind: 'webhook' | 'poll'; active: boolean; path: string | null; steps: Array<{ label: string; value: string }>; note?: string };
}

/** Provedor de IA e se a empresa já cadastrou a chave (só o final dela vem do servidor). */
export interface ProviderCredential {
  name: string;
  label: string;
  description?: string;
  /** O que acontece com a empresa sem chave (definido pela aplicação). */
  whenMissing?: string;
  configured: boolean;
  last4?: string;
  updatedAt?: string;
  updatedBy?: string;
}

/** O que a empresa usa de IA: papéis, provedores, a escolha dela e o que está valendo. */
export interface ModelsOverview {
  roles: Array<{ name: string; label: string; description?: string }>;
  providers: Array<{ name: string; label: string; description?: string; configured: boolean; defaults?: Record<string, string> }>;
  chosen: { provider: string; models: Record<string, string> } | null;
  active: { provider: string; models: Record<string, string>; source: 'empresa' | 'plataforma' } | null;
}

export class StudioError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'StudioError';
  }
}

export interface StudioClientOptions {
  /** Endereço das rotas do Dolfinhos. Padrão: `/dolfinhos`. */
  endpoint?: string;
  /** Cabeçalhos de cada pedido (ex.: o token de login). */
  headers?: () => Record<string, string> | Promise<Record<string, string>>;
  fetch?: typeof fetch;
}

/** Chamadas às rotas de administração do Dolfinhos. */
export function createStudioClient(options: StudioClientOptions = {}) {
  const endpoint = (options.endpoint ?? '/dolfinhos').replace(/\/$/, '');
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await doFetch(endpoint + path, {
        method,
        headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(await options.headers?.()) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new StudioError('Não foi possível falar com o servidor. Confira a conexão e tente de novo.', 0);
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const message = data?.error?.message ?? data?.message;
      throw new StudioError(
        typeof message === 'string' ? message : res.status === 403 ? 'Você não tem permissão para isso.' : `O servidor respondeu com erro ${res.status}.`,
        res.status,
      );
    }
    return data as T;
  }

  // Avisos ao vivo (`/stream`): uma conexão só para todas as telas abertas.
  const live = new Map<string, Set<() => void>>();
  let liveAbort: AbortController | null = null;
  const fireAll = () => live.forEach((set) => set.forEach((fn) => fn()));
  async function listen(signal: AbortSignal) {
    let wait = 2000;
    let connectedBefore = false;
    while (!signal.aborted) {
      try {
        const res = await doFetch(endpoint + '/stream', { headers: { accept: 'text/event-stream', ...(await options.headers?.()) }, signal });
        // Sem a rota, sem permissão ou sem login: nada a ouvir.
        if (res.status >= 400 && res.status < 500) return;
        if (!res.ok || !res.body) throw new Error(String(res.status));
        // Ao voltar de uma queda, avisos podem ter se perdido: recarrega tudo.
        if (connectedBefore) fireAll();
        connectedBefore = true;
        wait = 2000;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let end: number;
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            const type = /^event: (.+)$/m.exec(buffer.slice(0, end))?.[1];
            buffer = buffer.slice(end + 2);
            if (type) live.get(type)?.forEach((fn) => fn());
          }
        }
      } catch {
        if (signal.aborted) return;
      }
      await new Promise((r) => setTimeout(r, wait));
      wait = Math.min(wait * 2, 30_000);
    }
  }

  const q = (params: Record<string, string | undefined>) => {
    const s = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1])).toString();
    return s ? `?${s}` : '';
  };

  return {
    /** Endereço das rotas (ex.: `/dolfinhos`), para montar o do webhook. */
    endpoint,
    /** Chama `listener` quando chega o aviso `type` (ex.: `board.changed`). Devolve a função que cancela. */
    live(type: string, listener: () => void) {
      const set = live.get(type) ?? new Set();
      live.set(type, set.add(listener));
      if (!liveAbort) {
        liveAbort = new AbortController();
        void listen(liveAbort.signal);
      }
      return () => {
        set.delete(listener);
        if (!set.size) live.delete(type);
        if (!live.size) {
          liveAbort?.abort();
          liveAbort = null;
        }
      };
    },
    settings: () => request<Settings>('GET', '/settings'),
    saveSettings: (settings: Settings) => {
      const { updatedAt: _a, updatedBy: _b, ...rest } = settings;
      return request<Settings>('PUT', '/settings', rest);
    },
    capabilities: () => request<Capability[]>('GET', '/capabilities'),
    events: () => request<EventInfo[]>('GET', '/events'),
    /** Próximo horário de cada agenda. */
    schedules: () => request<Array<{ id: string; nextRunAt: string | null }>>('GET', '/schedules'),
    approvals: () => request<ApprovalItem[]>('GET', '/approvals'),
    decide: (item: ApprovalItem, approved: boolean, reason?: string) =>
      request<{ status: string; text: string }>('POST', `/approvals/${encodeURIComponent(item.sessionId)}`, {
        executionId: item.pendingApproval.executionId,
        approved,
        ...(reason ? { reason } : {}),
      }),
    audit: (params: { before?: string; limit?: number; sessionId?: string } = {}) =>
      request<AuditRecord[]>('GET', `/audit${q({ before: params.before, limit: params.limit?.toString(), sessionId: params.sessionId })}`),
    usage: (params: { from?: string; to?: string } = {}) => request<UsageSummary>('GET', `/usage${q(params)}`),
    operators: () => request<Operator[]>('GET', '/operators'),
    /** Cria (sem `version`) ou edita (com a `version` lida). */
    saveOperator: (operator: OperatorDraft) => request<Operator>('POST', '/operators', operator),
    capabilityChanges: () => request<{ history: CatalogDiff[]; operators: OperatorCatalogIssue[] }>('GET', '/capabilities/changes'),
    reports: (params: { schedule?: string; limit?: number } = {}) => request<ScheduledReport[]>('GET', `/reports${q({ schedule: params.schedule, limit: params.limit?.toString() })}`),
    operatorStats: (params: { from?: string; to?: string } = {}) => request<{ currency: string | null; operators: OperatorStats[] }>('GET', `/operators/stats${q(params)}`),
    knowledge: () => request<KnowledgeDoc[]>('GET', '/knowledge'),
    saveKnowledge: (doc: Partial<Pick<KnowledgeDoc, 'id'>> & Pick<KnowledgeDoc, 'title' | 'content' | 'audience'> & { tags?: string[] }) =>
      request<KnowledgeDoc>('POST', '/knowledge', doc),
    removeKnowledge: (id: string) => request<{ ok: true }>('DELETE', `/knowledge/${encodeURIComponent(id)}`),
    searchKnowledge: (query: string, audience: Audience) => request<KnowledgeHit[]>('GET', `/knowledge/search${q({ q: query, audience })}`),
    factSubjects: (type?: string) => request<Array<FactSubject & { count: number; lastAt: string }>>('GET', `/facts${q({ type })}`),
    facts: (subject: Pick<FactSubject, 'type' | 'id'>) => request<Fact[]>('GET', `/facts${q({ type: subject.type, id: subject.id })}`),
    forget: (id: string) => request<{ ok: true }>('DELETE', `/facts/${encodeURIComponent(id)}`),
    memoryItems: (filter: { kind?: MemoryKind; status?: 'proposed' | 'active'; mine?: boolean } = {}) =>
      request<MemoryItem[]>('GET', `/memory-items${q({ kind: filter.kind, status: filter.status, mine: filter.mine ? '1' : undefined })}`),
    /** Cria (sem `id`), edita ou aprova (`status: 'active'`). */
    saveMemoryItem: (item: MemoryItemDraft) => request<MemoryItem>('POST', '/memory-items', item),
    removeMemoryItem: (id: string) => request<{ ok: true }>('DELETE', `/memory-items/${encodeURIComponent(id)}`),
    /** Quadro de tarefas (todas as situações). */
    board: () => request<BoardTask[]>('GET', '/board?status=all'),
    saveTask: (task: TaskDraft) => request<BoardTask>('POST', '/board', task),
    credentials: () => request<ProviderCredential[]>('GET', '/credentials'),
    saveCredential: (name: string, value: string) => request<ProviderCredential>('PUT', `/credentials/${encodeURIComponent(name)}`, { value }),
    removeCredential: (name: string) => request<{ ok: true }>('DELETE', `/credentials/${encodeURIComponent(name)}`),
    connectors: () => request<Connector[]>('GET', '/connectors'),
    testConnector: (id: string, values: Record<string, string>) =>
      request<{ ok: true } | { ok: false; message: string }>('POST', `/connectors/${encodeURIComponent(id)}/test`, { values }),
    /** Testa e liga. Segredo em branco mantém o salvo. */
    saveConnector: (id: string, values: Record<string, string>) => request<Connector>('PUT', `/connectors/${encodeURIComponent(id)}`, { values }),
    enableConnector: (id: string, enabled: boolean) => request<Connector>('POST', `/connectors/${encodeURIComponent(id)}/enabled`, { enabled }),
    removeConnector: (id: string) => request<{ ok: true }>('DELETE', `/connectors/${encodeURIComponent(id)}`),
    models: () => request<ModelsOverview>('GET', '/models'),
    availableModels: (provider: string) => request<Array<{ id: string; label?: string }>>('GET', `/models/${encodeURIComponent(provider)}/available`),
    chooseModels: (choice: { provider: string; models: Record<string, string> }) => request<{ provider: string; models: Record<string, string> }>('PUT', '/models', choice),
    resetModels: () => request<{ ok: true }>('DELETE', '/models'),
  };
}

export type StudioClient = ReturnType<typeof createStudioClient>;

export interface StudioLabels {
  /** Nome de cada canal nas telas (ex.: `{ bot: 'Bot de atendimento' }`). */
  channels?: Record<string, string>;
  /** Nome de cada tipo de pessoa na memória (ex.: `{ contact: 'Contato', user: 'Pessoa da equipe' }`). */
  subjects?: Record<string, string>;
  /** Link para abrir o que originou um pedido (ex.: a conversa do bot). */
  approvalLink?: (item: ApprovalItem) => { href: string; label: string } | null;
}

interface StudioContextValue {
  client: StudioClient;
  labels: StudioLabels;
  locale: string;
  /** Navegação da aplicação (ex.: o `navigate` do roteador) para os links do Studio. */
  navigate?: (href: string) => void;
}

const StudioContext = createContext<StudioContextValue | null>(null);
export const StudioContextProvider = StudioContext.Provider;

export function useStudio() {
  const value = useContext(StudioContext);
  if (!value) throw new Error('Use os componentes do Dolfinhos Studio dentro de <StudioProvider>.');
  return value;
}

/** Carrega um recurso e recarrega sob demanda; ignora respostas de pedidos antigos. */
/** Recarrega quando chega o aviso (de qualquer instância do servidor). */
export function useLive(type: string, reload: () => unknown) {
  const { client } = useStudio();
  const latest = useRef(reload);
  latest.current = reload;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Vários avisos seguidos viram uma recarga só.
    const stop = client.live(type, () => {
      clearTimeout(timer);
      timer = setTimeout(() => void latest.current(), 250);
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [client, type]);
}

export function useResource<T>(load: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const seq = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(load, deps);
  const reload = useCallback(async () => {
    const id = ++seq.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await run();
      if (id === seq.current) setState({ data, error: null, loading: false });
    } catch (e) {
      if (id === seq.current) setState((s) => ({ ...s, error: e instanceof Error ? e.message : String(e), loading: false }));
    }
  }, [run]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { ...state, reload, setData: (data: T) => setState((s) => ({ ...s, data })) };
}
