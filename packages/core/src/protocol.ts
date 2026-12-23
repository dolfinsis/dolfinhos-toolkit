/**
 * Protocolo de eventos SSE do Dolfinhos.
 *
 * Este módulo não importa nada de runtime pesado: ele é compartilhado entre o
 * servidor (que codifica) e o cliente React (que decodifica).
 */

export type ToolResultStatus = 'success' | 'error' | 'rejected';

export type RunErrorCode =
  | 'bad_request'
  | 'unauthorized'
  | 'session_not_found'
  | 'approval_not_found'
  | 'conflict'
  | 'max_turns_exceeded'
  | 'provider_error'
  | 'aborted'
  | 'network_error'
  | 'budget_exceeded'
  | 'internal_error';

export interface RunUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  /** Parte da entrada que veio do cache do provedor (costuma custar menos). */
  cachedInputTokens?: number;
}

/** Uso de um modelo numa execução, para custos. */
export interface ModelUsage {
  /** `provedor:modelo` (ex.: `deepseek.chat:deepseek-flash`) ou o id do gateway. */
  model: string;
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  /** Operador cadastrado que fez as chamadas (para os limites por operador). */
  operatorId?: string;
}

/** Natureza da ação, usada pelas políticas (ex.: "toda exclusão pergunta"). */
export type CapabilityKind = 'read' | 'create' | 'update' | 'delete' | 'action' | 'send';

export type DolfinhosEvent =
  | { type: 'run.started'; sessionId: string; runId: string }
  | {
      type: 'agent.active';
      agentId: string;
      agentName: string;
      /** Operador cadastrado que este agente representa (rosto e nome no painel). */
      operatorId?: string;
      /** Presente quando a troca veio de um handoff. */
      fromAgentId?: string;
      reason?: string;
    }
  | { type: 'text.delta'; agentId: string; chunk: string }
  | {
      type: 'tool.calling';
      agentId: string;
      toolCallId: string;
      toolName: string;
      title?: string;
      args: unknown;
      /** Natureza da ação. Ausente nos passos internos do assistente (montar equipe, buscar ações). */
      kind?: CapabilityKind;
      /** Item da aplicação que a ação mexe, como `deals:4`. */
      target?: string;
    }
  | {
      type: 'tool.approval_required';
      agentId: string;
      executionId: string;
      toolCallId: string;
      toolName: string;
      title?: string;
      args: unknown;
      description?: string;
      summary?: string;
      /** Natureza da ação. Ausente nos passos internos do assistente (montar equipe, buscar ações). */
      kind?: CapabilityKind;
      /** Item da aplicação que a ação mexe, como `deals:4`. */
      target?: string;
    }
  | {
      type: 'tool.result';
      agentId: string;
      toolCallId: string;
      toolName: string;
      title?: string;
      status: ToolResultStatus;
      output: unknown;
      /** Tabela ou gráfico para mostrar na conversa. */
      artifact?: Artifact;
    }
  | {
      type: 'run.completed';
      /** `awaiting_approval` quando a execução pausou esperando o usuário. */
      status: 'completed' | 'awaiting_approval';
      usage: RunUsage;
      durationMs: number;
    }
  | { type: 'run.error'; code: RunErrorCode; message: string };

export type DolfinhosEventType = DolfinhosEvent['type'];

/** Corpo do POST aceito pelo endpoint do Dolfinhos. */
export interface DolfinhosRequestBody {
  sessionId?: string;
  /** Nova mensagem do usuário. Envie `message` ou `approval`, nunca os dois. */
  message?: string;
  /** Resposta a um `tool.approval_required`. */
  approval?: { executionId: string; approved: boolean; reason?: string };
  /** Contexto de tela (informativo, nunca usado para autorização). */
  context?: Record<string, unknown>;
}

export function encodeSSE(event: DolfinhosEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * Parser incremental de Server-Sent Events. Recebe pedaços de texto em
 * qualquer fronteira e chama `onEvent` para cada evento completo.
 */
export function createSSEParser(onEvent: (event: DolfinhosEvent) => void) {
  let buffer = '';

  function flushBlock(block: string) {
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('data:')) data.push(line.slice(line.startsWith('data: ') ? 6 : 5));
    }
    if (data.length === 0) return; // comentário/heartbeat
    onEvent(JSON.parse(data.join('\n')) as DolfinhosEvent);
  }

  return {
    feed(chunk: string) {
      // Um "\r" no fim do pedaço pode ser metade de um "\r\n": só normaliza depois.
      buffer = (buffer + chunk).replace(/\r\n|\r(?!$)/g, '\n');
      let index: number;
      while ((index = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        flushBlock(block);
      }
    },
    end() {
      if (buffer.trim()) flushBlock(buffer);
      buffer = '';
    },
  };
}

// --- Estado de conversa para a interface ----------------------------------

export type TranscriptToolStatus = 'queued' | 'running' | 'awaiting_approval' | ToolResultStatus;

export interface TranscriptToolCall {
  toolCallId: string;
  toolName: string;
  title?: string;
  args: unknown;
  status: TranscriptToolStatus;
  output?: unknown;
  executionId?: string;
  /** Tabela ou gráfico que a tool mostrou na conversa. */
  artifact?: Artifact;
}

export type ArtifactValue = string | number | boolean | null;

export interface ArtifactColumn {
  key: string;
  label: string;
  /** Padrão: `text`. `date` é ISO; `percent` é fração (0,25 = 25%). */
  type?: 'text' | 'number' | 'money' | 'percent' | 'date';
  /** Moeda de `money` (ex.: `BRL`). */
  currency?: string;
}

/** Saída rica: tabela ou gráfico, com os dados reais da consulta (não digitados pelo modelo). */
export interface Artifact {
  kind: 'table' | 'chart';
  title: string;
  columns: ArtifactColumn[];
  rows: Array<Record<string, ArtifactValue>>;
  /** `x`: coluna das categorias; `y`: colunas numéricas. */
  chart?: { type: 'bar' | 'line' | 'pie'; x: string; y: string[] };
  note?: string;
}

export interface TranscriptMessage {
  id: string;
  role: 'user' | 'assistant';
  agentId?: string;
  agentName?: string;
  text: string;
  tools: TranscriptToolCall[];
}

export interface PendingApprovalView {
  executionId: string;
  agentId: string;
  toolCallId: string;
  toolName: string;
  title?: string;
  args: unknown;
  description?: string;
  summary?: string;
  kind?: CapabilityKind;
  target?: string;
}

export interface ChatState {
  sessionId: string | null;
  messages: TranscriptMessage[];
  activeAgent: { id: string; name: string; operatorId?: string } | null;
  pendingApproval: PendingApprovalView | null;
  status: 'idle' | 'streaming' | 'awaiting_approval' | 'error';
  error: { code: RunErrorCode; message: string } | null;
  usage: RunUsage | null;
}

/** Resposta do GET de histórico de uma sessão. */
export interface SessionSnapshot {
  sessionId: string;
  activeAgent: { id: string; name: string; operatorId?: string };
  messages: TranscriptMessage[];
  pendingApproval: PendingApprovalView | null;
}

export const initialChatState: ChatState = {
  sessionId: null,
  messages: [],
  activeAgent: null,
  pendingApproval: null,
  status: 'idle',
  error: null,
  usage: null,
};

export function chatStateFromSnapshot(snapshot: SessionSnapshot): ChatState {
  return {
    ...initialChatState,
    sessionId: snapshot.sessionId,
    messages: snapshot.messages,
    activeAgent: snapshot.activeAgent,
    pendingApproval: snapshot.pendingApproval,
    status: snapshot.pendingApproval ? 'awaiting_approval' : 'idle',
  };
}

let localIds = 0;
const nextId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(localIds++).toString(36)}`;

/** Acrescenta a mensagem do usuário antes de a resposta chegar. */
export function addUserMessage(state: ChatState, text: string): ChatState {
  return {
    ...state,
    messages: [...state.messages, { id: nextId('user'), role: 'user', text, tools: [] }],
    status: 'streaming',
    error: null,
    pendingApproval: null,
  };
}

/** Aplica um evento SSE ao estado da conversa (função pura). */
export function reduceChatEvent(state: ChatState, event: DolfinhosEvent): ChatState {
  switch (event.type) {
    case 'run.started':
      return { ...state, sessionId: event.sessionId, status: 'streaming', error: null };
    case 'agent.active':
      return { ...state, activeAgent: { id: event.agentId, name: event.agentName, ...(event.operatorId ? { operatorId: event.operatorId } : {}) } };
    case 'text.delta':
      return withAssistant(state, event.agentId, (m) => ({ ...m, text: m.text + event.chunk }), true);
    case 'tool.calling':
      return upsertTool(state, event.agentId, {
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        ...(event.title ? { title: event.title } : {}),
        args: event.args,
        status: 'running',
      });
    case 'tool.approval_required': {
      const next = upsertTool(state, event.agentId, {
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        ...(event.title ? { title: event.title } : {}),
        args: event.args,
        status: 'awaiting_approval',
        executionId: event.executionId,
      });
      const { type: _type, ...pending } = event;
      return { ...next, pendingApproval: pending };
    }
    case 'tool.result': {
      // Transferências aparecem como troca de agente, nunca como linha de tool.
      if (event.toolName.startsWith('transfer_to_')) return state;
      const next = upsertTool(state, event.agentId, {
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        ...(event.title ? { title: event.title } : {}),
        args: findTool(state, event.toolCallId)?.args,
        status: event.status,
        output: event.output,
        ...(event.artifact ? { artifact: event.artifact } : {}),
      });
      const cleared = state.pendingApproval?.toolCallId === event.toolCallId;
      return cleared ? { ...next, pendingApproval: null } : next;
    }
    case 'run.completed':
      return {
        ...state,
        status: event.status === 'awaiting_approval' ? 'awaiting_approval' : 'idle',
        usage: event.usage,
        // Execução concluída não deixa aprovação para trás.
        ...(event.status === 'completed' ? { pendingApproval: null } : {}),
      };
    case 'run.error':
      return {
        ...state,
        status: 'error',
        error: { code: event.code, message: event.message },
        // A aprovação já foi decidida em outro lugar: o card não deve ficar preso.
        ...(event.code === 'approval_not_found' ? { pendingApproval: null } : {}),
      };
  }
}

function findTool(state: ChatState, toolCallId: string) {
  for (let i = state.messages.length - 1; i >= 0; i--) {
    const tool = state.messages[i]!.tools.find((t) => t.toolCallId === toolCallId);
    if (tool) return tool;
  }
  return undefined;
}

function upsertTool(state: ChatState, agentId: string, tool: TranscriptToolCall): ChatState {
  const index = state.messages.findLastIndex((m) => m.tools.some((t) => t.toolCallId === tool.toolCallId));
  if (index !== -1) {
    const messages = [...state.messages];
    const message = messages[index]!;
    messages[index] = {
      ...message,
      tools: message.tools.map((t) => (t.toolCallId === tool.toolCallId ? { ...t, ...tool, args: tool.args ?? t.args } : t)),
    };
    return { ...state, messages };
  }
  return withAssistant(state, agentId, (m) => ({ ...m, tools: [...m.tools, tool] }));
}

/**
 * Edita a última mensagem do agente. Cria uma nova se quem fala mudou ou se é
 * texto chegando depois de tools (resposta de um passo seguinte).
 */
function withAssistant(
  state: ChatState,
  agentId: string,
  edit: (message: TranscriptMessage) => TranscriptMessage,
  isText = false,
): ChatState {
  const messages = [...state.messages];
  const last = messages.at(-1);
  if (last?.role === 'assistant' && last.agentId === agentId && !(isText && last.tools.length > 0)) {
    messages[messages.length - 1] = edit(last);
  } else {
    const agentName = state.activeAgent?.id === agentId ? state.activeAgent.name : undefined;
    messages.push(
      edit({ id: nextId('assistant'), role: 'assistant', agentId, ...(agentName ? { agentName } : {}), text: '', tools: [] }),
    );
  }
  return { ...state, messages };
}
