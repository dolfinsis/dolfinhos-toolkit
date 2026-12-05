import { simulateReadableStream, type ModelMessage } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { redactSecrets } from './credentials.js';
import type { Pod } from './pod.js';
import type { PolicyRule, PolicyRuleData } from './policy.js';
import { drainRun, runPod, type CoreEvent, type RunResult } from './run.js';
import type { DolfinhosTool, ServerContext } from './tool.js';

/**
 * Avaliações: uma conversa gravada vira teste de regressão. O modelo é
 * substituído pelo que ele respondeu na gravação; as ferramentas da aplicação
 * devolvem o resultado gravado (nada roda de verdade). O que muda entre a
 * gravação e agora é a aplicação: regras, parâmetros, ferramentas, operadores.
 */
export interface EvalToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface EvalStep {
  agentId?: string;
  text?: string;
  toolCalls: EvalToolCall[];
}

export interface EvalRecordedResult {
  status: 'success' | 'error' | 'rejected';
  output: unknown;
}

/**
 * O que aconteceu com cada chamada: `ran` rodou sem perguntar, `asked` pediu
 * aprovação, `denied` uma regra ou limite barrou, `invalid` os parâmetros não
 * valem mais, `missing` a ferramenta não existe para o agente, `error` falhou,
 * `rejected` alguém recusou.
 */
export type EvalOutcome = 'ran' | 'asked' | 'denied' | 'invalid' | 'missing' | 'error' | 'rejected';

export interface EvalExpectation {
  toolCallId: string;
  tool: string;
  outcome: EvalOutcome;
}

export interface EvalCase {
  version: 1;
  name: string;
  recordedAt: string;
  /** Pod que atendeu a conversa (padrão: o principal). */
  pod?: string;
  /** Mensagens das pessoas, na ordem. */
  messages: string[];
  /** Cada resposta do modelo, na ordem em que aconteceram (de todos os agentes). */
  steps: EvalStep[];
  /** Resultado gravado de cada chamada, por id. */
  results: Record<string, EvalRecordedResult>;
  /** O que aconteceu com cada chamada quando o caso foi gravado. */
  expected: EvalExpectation[];
}

export interface EvalDifference {
  toolCallId: string;
  tool: string;
  expected: EvalOutcome | null;
  actual: EvalOutcome | null;
}

export interface EvalReport {
  name: string;
  passed: boolean;
  outcomes: EvalExpectation[];
  differences: EvalDifference[];
}

export interface EvalRunOptions<TCtx extends object> {
  pod: Pod<TCtx>;
  ctx: TCtx;
  policies?: ReadonlyArray<ReadonlyArray<PolicyRule<TCtx>>>;
  tenantPolicies?: ReadonlyArray<PolicyRuleData>;
}

/**
 * Ferramentas da orquestração que rodam de verdade na repetição: não mudam
 * dados e decidem o caminho da conversa (criar especialista, acionar operador).
 */
const ORCHESTRATION = new Set(['buscar_capacidades', 'delegar_tarefa', 'propor_plano', 'concluir_tarefa', 'acionar_operador']);

const MAX_OUTPUT_CHARS = 4000;

/** Tira chaves e corta saídas grandes antes de guardar o caso num arquivo. */
function clean(value: unknown): unknown {
  const text = redactSecrets(JSON.stringify(value ?? null));
  if (text.length > MAX_OUTPUT_CHARS) return { resumo: `${text.slice(0, MAX_OUTPUT_CHARS)}…` };
  return JSON.parse(text);
}

const textOf = (content: unknown) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((p: { type?: string; text?: string }) => (p.type === 'text' ? (p.text ?? '') : '')).join('')
      : '';

/** Monta o caso a partir do histórico de uma sessão (sem `expected`: use `recordEval`). */
export function caseFromMessages(name: string, messages: ModelMessage[], pod?: string): Omit<EvalCase, 'expected'> {
  const turns: string[] = [];
  const steps: EvalStep[] = [];
  const results: Record<string, EvalRecordedResult> = {};
  for (const message of messages) {
    if (message.role === 'user') {
      const text = textOf(message.content).trim();
      if (text) turns.push(text);
    } else if (message.role === 'assistant') {
      const parts = Array.isArray(message.content) ? message.content : [{ type: 'text' as const, text: message.content }];
      const agentId = (message.providerOptions?.dolfinhos as { agentId?: string } | undefined)?.agentId;
      const text = textOf(parts);
      steps.push({
        ...(agentId ? { agentId } : {}),
        ...(text ? { text } : {}),
        toolCalls: parts.flatMap((p) => (p.type === 'tool-call' ? [{ id: p.toolCallId, name: p.toolName, input: clean(p.input) }] : [])),
      });
    } else if (message.role === 'tool') {
      for (const part of message.content) {
        if (part.type !== 'tool-result') continue;
        const status = (part.providerOptions?.dolfinhos as { status?: EvalRecordedResult['status'] } | undefined)?.status ?? 'success';
        const output = part.output.type === 'json' || part.output.type === 'text' ? part.output.value : null;
        results[part.toolCallId] = { status, output: clean(output) };
      }
    }
  }
  return { version: 1, name, recordedAt: new Date().toISOString(), ...(pod ? { pod } : {}), messages: turns, steps, results };
}

function scripted(steps: EvalStep[]) {
  let index = 0;
  return new MockLanguageModelV4({
    provider: 'dolfinhos-eval',
    modelId: 'gravacao',
    doStream: async () => {
      // Depois do fim da gravação o modelo só para: a conversa mudou de rumo.
      const step = steps[index++] ?? { toolCalls: [] };
      const chunks: any[] = [{ type: 'stream-start', warnings: [] }];
      if (step.text) chunks.push({ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: step.text }, { type: 'text-end', id: 't' });
      for (const call of step.toolCalls) chunks.push({ type: 'tool-call', toolCallId: call.id, toolName: call.name, input: JSON.stringify(call.input ?? {}) });
      chunks.push({
        type: 'finish',
        finishReason: { unified: step.toolCalls.length ? 'tool-calls' : 'stop', raw: undefined },
        usage: { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } },
      });
      return { stream: simulateReadableStream({ chunks }) };
    },
  });
}

function errorText(output: unknown) {
  const error = (output as { error?: unknown } | null)?.error;
  return typeof error === 'string' ? error : 'Falhou na gravação.';
}

/** O pod com o modelo da gravação e as ferramentas da aplicação devolvendo o resultado gravado. */
function replayPod<TCtx extends object>(pod: Pod<TCtx>, evalCase: Pick<EvalCase, 'steps' | 'results'>): Pod<TCtx> {
  const model = scripted(evalCase.steps);
  const stub = (tool: DolfinhosTool<TCtx>): DolfinhosTool<TCtx> =>
    ORCHESTRATION.has(tool.name)
      ? tool
      : {
          ...tool,
          execute: (_input, _ctx, meta) => {
            const recorded = evalCase.results[meta.toolCallId];
            if (!recorded) return { aviso: 'Na gravação esta chamada não rodou.' };
            if (recorded.status === 'error') throw new Error(errorText(recorded.output));
            return recorded.output;
          },
        };
  const agents = new Map([...pod.agents].map(([id, agent]) => [id, { ...agent, model, tools: agent.tools?.map(stub) }]));
  return {
    ...pod,
    agents,
    catalog: pod.catalog.map(stub),
    ...(pod.orchestration ? { orchestration: { ...pod.orchestration, workerModel: model } } : {}),
  };
}

function outcomeOf(event: Extract<CoreEvent, { type: 'tool.result' }>, asked: boolean): EvalOutcome {
  if (event.status === 'rejected') return 'rejected';
  if (event.status === 'success') return asked ? 'asked' : 'ran';
  const output = event.output as { denied?: boolean; error?: unknown } | null;
  if (output?.denied) return 'denied';
  const error = typeof output?.error === 'string' ? output.error : '';
  if (error.startsWith('Parâmetros inválidos')) return 'invalid';
  if (/indisponível|não permitida/.test(error)) return 'missing';
  return 'error';
}

/** Repete a conversa gravada com a aplicação de agora e diz o que aconteceu com cada chamada. */
export async function replayEval<TCtx extends object = ServerContext>(evalCase: Omit<EvalCase, 'expected'>, options: EvalRunOptions<TCtx>): Promise<EvalExpectation[]> {
  const pod = replayPod(options.pod, evalCase);
  const outcomes = new Map<string, EvalExpectation>();
  const asked = new Set<string>();
  const onEvent = (event: CoreEvent) => {
    if (event.type === 'tool.approval_required') {
      asked.add(event.toolCallId);
      outcomes.set(event.toolCallId, { toolCallId: event.toolCallId, tool: event.toolName, outcome: 'asked' });
    } else if (event.type === 'tool.result') {
      outcomes.set(event.toolCallId, { toolCallId: event.toolCallId, tool: event.toolName, outcome: outcomeOf(event, asked.has(event.toolCallId)) });
    }
  };
  let state: Pick<RunResult, 'messages' | 'activeAgentId' | 'pending' | 'agents' | 'plan'> = { messages: [], activeAgentId: pod.entryAgentId, pending: null, agents: [], plan: null };
  let ids = 0;
  const base = { pod, ctx: options.ctx, generateId: () => `eval-${++ids}`, ...(options.policies ? { policies: options.policies } : {}), ...(options.tenantPolicies ? { tenantPolicies: options.tenantPolicies } : {}) };
  for (const message of evalCase.messages) {
    let result = await drainRun(runPod({ ...base, ...state, message }), onEvent);
    // Aprovação: segue o que a pessoa fez na gravação (recusou → recusa; senão aprova).
    for (let guard = 0; result.status === 'awaiting_approval' && result.pending && guard < 20; guard++) {
      const approved = evalCase.results[result.pending.call.toolCallId]?.status !== 'rejected';
      result = await drainRun(runPod({ ...base, ...result, approval: { executionId: result.pending.executionId, approved } }), onEvent);
    }
    state = result;
  }
  return [...outcomes.values()];
}

/** Monta o caso e grava o que acontece hoje como o esperado. */
export async function recordEval<TCtx extends object = ServerContext>(name: string, messages: ModelMessage[], options: EvalRunOptions<TCtx> & { podName?: string }): Promise<EvalCase> {
  const base = caseFromMessages(name, messages, options.podName);
  return { ...base, expected: await replayEval(base, options) };
}

/** Repete o caso e compara com o esperado. */
export async function runEval<TCtx extends object = ServerContext>(evalCase: EvalCase, options: EvalRunOptions<TCtx>): Promise<EvalReport> {
  const outcomes = await replayEval(evalCase, options);
  const actual = new Map(outcomes.map((o) => [o.toolCallId, o]));
  const expected = new Map(evalCase.expected.map((o) => [o.toolCallId, o]));
  const differences: EvalDifference[] = [];
  for (const [id, e] of expected) {
    const a = actual.get(id);
    if (a?.outcome !== e.outcome) differences.push({ toolCallId: id, tool: e.tool, expected: e.outcome, actual: a?.outcome ?? null });
  }
  for (const [id, a] of actual) if (!expected.has(id)) differences.push({ toolCallId: id, tool: a.tool, expected: null, actual: a.outcome });
  return { name: evalCase.name, passed: differences.length === 0, outcomes, differences };
}
