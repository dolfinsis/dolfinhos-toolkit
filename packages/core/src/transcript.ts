import type { ModelMessage } from 'ai';
import type { PendingApproval } from './memory.js';
import type { DynamicAgentSpec } from './orchestrator.js';
import type { Pod } from './pod.js';
import type { Artifact, SessionSnapshot, TranscriptMessage, TranscriptToolCall, TranscriptToolStatus } from './protocol.js';
import { HANDOFF_PREFIX, screenInfo } from './tool.js';

interface SnapshotSource {
  id: string;
  activeAgentId: string;
  messages: ModelMessage[];
  pending: PendingApproval | null;
  /** Especialistas criados pelo orquestrador nesta sessão. */
  agents?: DynamicAgentSpec[] | undefined;
}

/** Converte o histórico salvo no formato que a interface exibe. */
export function toSessionSnapshot(state: SnapshotSource, pod: Pod<any>): SessionSnapshot {
  const agentName = (id?: string) => (id ? (pod.agents.get(id)?.name ?? state.agents?.find((a) => a.id === id)?.name) : undefined);
  // Tools de agentes fixos, do catálogo (usadas por especialistas) e a de concluir tarefa.
  const allTools = [...[...pod.agents.values()].flatMap((a) => a.tools ?? []), ...pod.catalog, ...(pod.orchestration ? [pod.orchestration.completeTool] : [])];
  const findTool = (name: string) => allTools.find((t) => t.name === name);
  const titleOf = (agentId: string | undefined, toolName: string) =>
    (agentId ? pod.agents.get(agentId)?.tools?.find((t) => t.name === toolName)?.title : undefined) ?? findTool(toolName)?.title;
  const out: TranscriptMessage[] = [];
  const tools = new Map<string, TranscriptToolCall>();

  state.messages.forEach((message, index) => {
    if (message.role === 'user') {
      const text =
        typeof message.content === 'string'
          ? message.content
          : message.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
      out.push({ id: `m${index}`, role: 'user', text, tools: [] });
      return;
    }

    if (message.role === 'assistant') {
      const agentId = readTag(message.providerOptions, 'agentId');
      const name = agentName(agentId);
      // Mesma regra do reducer: troca de agente ou texto depois de tools abre mensagem nova.
      const targetFor = (isText: boolean) => {
        const last = out.at(-1);
        if (last?.role === 'assistant' && last.agentId === agentId && !(isText && last.tools.length > 0)) return last;
        const created: TranscriptMessage = {
          id: `m${index}-${out.length}`,
          role: 'assistant',
          ...(agentId ? { agentId } : {}),
          ...(name ? { agentName: name } : {}),
          text: '',
          tools: [],
        };
        out.push(created);
        return created;
      };
      const parts = typeof message.content === 'string' ? [{ type: 'text' as const, text: message.content }] : message.content;
      for (const part of parts) {
        if (part.type === 'text' && part.text) targetFor(true).text += part.text;
        if (part.type === 'tool-call' && !part.toolName.startsWith(HANDOFF_PREFIX)) {
          const title = titleOf(agentId, part.toolName);
          const tool: TranscriptToolCall = {
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            ...(title ? { title } : {}),
            args: part.input,
            status: 'queued',
          };
          targetFor(false).tools.push(tool);
          tools.set(part.toolCallId, tool);
        }
      }
      return;
    }

    if (message.role === 'tool') {
      for (const part of message.content) {
        if (part.type !== 'tool-result') continue;
        const tool = tools.get(part.toolCallId);
        if (!tool) continue;
        tool.status = (readTag(part.providerOptions, 'status') as TranscriptToolStatus | undefined) ?? 'success';
        tool.output = 'value' in part.output ? part.output.value : undefined;
        const artifact = (part.providerOptions as { dolfinhos?: { artifact?: Artifact } } | undefined)?.dolfinhos?.artifact;
        if (artifact) tool.artifact = artifact;
      }
    }
  });

  const pending = state.pending;
  if (pending) {
    const tool = tools.get(pending.call.toolCallId);
    if (tool) {
      tool.status = 'awaiting_approval';
      tool.executionId = pending.executionId;
    }
  }
  const pendingTool = pending ? findTool(pending.call.toolName) : undefined;

  return {
    sessionId: state.id,
    activeAgent: {
      id: state.activeAgentId,
      name: agentName(state.activeAgentId) ?? state.activeAgentId,
      ...((operatorId) => (operatorId ? { operatorId } : {}))(
        pod.agents.get(state.activeAgentId)?.operatorId ?? state.agents?.find((a) => a.id === state.activeAgentId)?.operatorId,
      ),
    },
    messages: out,
    pendingApproval: pending
      ? {
          executionId: pending.executionId,
          agentId: pending.call.agentId,
          toolCallId: pending.call.toolCallId,
          toolName: pending.call.toolName,
          ...(pendingTool?.title ? { title: pendingTool.title } : {}),
          args: pending.call.input,
          ...(pendingTool ? { description: pendingTool.description } : {}),
          ...(pending.summary ? { summary: pending.summary } : {}),
          ...(pendingTool ? screenInfo(pendingTool, pending.call.input) : {}),
        }
      : null,
  };
}

function readTag(options: unknown, key: string): string | undefined {
  const value = (options as { dolfinhos?: Record<string, unknown> } | undefined)?.dolfinhos?.[key];
  return typeof value === 'string' ? value : undefined;
}
