import { jsonSchema, stepCountIs, streamText, tool as aiTool, type JSONValue, type ModelMessage, type ToolSet } from 'ai';
import { ARTIFACT, isWithArtifact } from './analysis.js';
import type { PendingApproval, QueuedToolCall } from './memory.js';
import type { Artifact } from './protocol.js';
import { buildWorker, DIRECTIVE, isDirective, type ApprovedPlan, type CatalogEntry, type Directive, type DynamicAgentSpec } from './orchestrator.js';
import { handoffToolName, resolvePrompt, resolveValue, type AgentConfig, type Pod, type PromptArgs } from './pod.js';
import { redactSecrets } from './credentials.js';
import { startSpan, withSpan, type TelemetryAttributes, type TelemetryTracer } from './telemetry.js';
import type { DolfinhosEvent, ModelUsage, RunErrorCode, RunUsage } from './protocol.js';
import { capabilityInfo, decideWithTenant, DEFAULT_POLICIES, toolRules, type Actor, type PolicyDecision, type PolicyRule, type PolicyRuleData } from './policy.js';
import { capabilityDescription, HANDOFF_PREFIX, modelInputSchema, screenInfo, toolJsonSchema, type CapabilityKind, type DolfinhosTool, type RiskLevel, type ScreenContext, type ServerContext } from './tool.js';

/** Eventos emitidos pelo core (o `run.started` é responsabilidade do servidor). */
export type CoreEvent = Exclude<DolfinhosEvent, { type: 'run.started' }>;

export interface ApprovalDecision {
  executionId: string;
  approved: boolean;
  reason?: string;
  /** Quem decidiu, quando não é o próprio dono da sessão (ex.: um gerente na caixa de aprovações). */
  decidedBy?: Actor;
}

export interface RunPodInput<TCtx extends object = ServerContext> {
  pod: Pod<TCtx>;
  /** Contexto seguro (tenant, usuário, permissões), montado no servidor. */
  ctx: TCtx;
  /** Contexto de tela vindo do frontend. */
  screen?: ScreenContext;
  /** Histórico anterior da sessão. */
  messages?: ModelMessage[];
  activeAgentId?: string;
  pending?: PendingApproval | null;
  /** Nova mensagem do usuário. Informe `message` ou `approval`. */
  message?: string;
  approval?: ApprovalDecision;
  abortSignal?: AbortSignal;
  /**
   * Mesmo valor nas novas tentativas de um trabalho (ex.: o id do job da fila):
   * a mesma ação com a mesma entrada recebe a mesma `idempotencyKey`. Padrão: um id novo.
   */
  idempotencyScope?: string;
  generateId?: () => string;
  /**
   * Camadas de política da aplicação, depois dos padrões do toolkit e das
   * regras de cada tool. A última regra que casar vence.
   */
  policies?: ReadonlyArray<ReadonlyArray<PolicyRule<TCtx>>>;
  /**
   * Regras da empresa (dados editáveis). Só restringem, a não ser onde a
   * regra da aplicação que decidiu é `tenantOverridable`.
   */
  tenantPolicies?: ReadonlyArray<PolicyRuleData>;
  /** Instruções extras para todos os agentes (ex.: preferências da empresa). */
  instructions?: string;
  /** Chamado a cada decisão sobre uma capacidade, para o registro de auditoria. */
  onAudit?: (entry: AuditEntry) => void | Promise<void>;
  /** Especialistas já criados nesta sessão (pods com orquestrador). */
  agents?: DynamicAgentSpec[];
  /** Plano aprovado em andamento. Uma nova mensagem do usuário o encerra. */
  plan?: ApprovedPlan | null;
  /** Tracer do OpenTelemetry: um span por chamada de ferramenta, filho do span ativo. */
  tracer?: TelemetryTracer;
}

/** Uma decisão sobre uma capacidade: o que foi pedido, quem decidiu e no que deu. */
export interface AuditEntry {
  at: string;
  agentId: string;
  toolCallId: string;
  capability: string;
  kind: CapabilityKind;
  risk: RiskLevel;
  input: unknown;
  /**
   * `auto`: a política liberou; `approved`/`rejected`: o usuário decidiu;
   * `denied`: a política barrou; `failed`: não chegou a decidir (erro ou interrupção).
   */
  decision: 'auto' | 'approved' | 'rejected' | 'denied' | 'failed';
  /** Regra de política que decidiu. */
  rule?: string;
  status: 'success' | 'error' | 'rejected' | 'denied';
  error?: string;
  /** Quem aprovou ou recusou, quando foi alguém além do dono da sessão. */
  decidedBy?: Actor;  /** Operador cadastrado que pediu a ação. */
  operatorId?: string;
}

export interface RunResult {
  status: 'completed' | 'awaiting_approval' | 'failed';
  messages: ModelMessage[];
  activeAgentId: string;
  pending: PendingApproval | null;
  usage: RunUsage;
  /** Uso por modelo, para calcular custo. */
  modelUsage: ModelUsage[];
  agents: DynamicAgentSpec[];
  plan: ApprovedPlan | null;
}

type CallOutcome =
  | { type: 'done' }
  | { type: 'pause'; executionId: string; summary?: string }
  | { type: 'handoff'; handoff: NonNullable<PendingApproval['handoff']>; closeQueue?: boolean };

const HANDOFF_SCHEMA = jsonSchema<{ reason?: string }>({
  type: 'object',
  properties: { reason: { type: 'string', description: 'Motivo da transferência, em uma frase.' } },
  additionalProperties: false,
});

/**
 * Executa uma rodada do pod: processa a mensagem (ou a decisão de aprovação),
 * chama os modelos, executa tools e faz handoffs até o agente responder,
 * pausar para aprovação ou estourar `maxTurns`.
 *
 * Emite eventos conforme acontecem e devolve o novo estado da sessão no
 * `return` do gerador.
 */
export async function* runPod<TCtx extends object = ServerContext>(
  input: RunPodInput<TCtx>,
): AsyncGenerator<CoreEvent, RunResult> {
  const started = Date.now();
  const { pod, ctx, abortSignal } = input;
  const screen = input.screen ?? {};
  const promptArgs: PromptArgs<TCtx> = { ctx, screen };
  const generateId = input.generateId ?? (() => crypto.randomUUID());
  const idempotencyScope = input.idempotencyScope ?? generateId();
  // Quantas vezes cada ação com a mesma entrada já rodou nesta execução: duas iguais de propósito ganham chaves diferentes.
  const repeats = new Map<string, number>();
  // Chamadas sem resultado (execução interrompida por queda ou deploy) quebram
  // a conversa no provedor: fecha cada uma com um erro antes de seguir.
  const messages = closeOrphanCalls(input.messages ?? [], input.pending);
  const usage: RunUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0, cachedInputTokens: 0 };
  const byModel = new Map<string, ModelUsage>();
  const allowedTools = new Map<string, DolfinhosTool<TCtx>[]>();

  const dynamic = new Map((input.agents ?? []).map((spec) => [spec.id, spec]));
  const workers = new Map<string, AgentConfig<TCtx>>();
  // Uma mensagem nova do usuário encerra o plano anterior; aprovações no meio do plano o mantêm.
  let plan: ApprovedPlan | null = input.message !== undefined ? null : (input.plan ?? null);
  let catalogCache: Promise<CatalogEntry[]> | undefined;

  let spawnedThisRun = 0;
  /** Ações (não consultas) de cada agente com `maxActions` nesta execução. */
  const actionsBy = new Map<string, number>();
  /** Situação e decisão de cada chamada, para o span dela (só com `tracer`). */
  const traced = new Map<string, { status?: string; decision?: string; ran?: boolean }>();
  const note = (toolCallId: string, info: { status?: string; decision?: string }) => {
    if (input.tracer) traced.set(toolCallId, { ...traced.get(toolCallId), ...info });
  };

  let agent = getAgent(input.activeAgentId ?? '') ?? getAgent(pod.entryAgentId)!;
  // Mensagem nova não é para o especialista de uma tarefa anterior: volta para quem o criou.
  while (input.message !== undefined && dynamic.has(agent.id)) {
    agent = getAgent(dynamic.get(agent.id)!.parentId) ?? getAgent(pod.entryAgentId)!;
  }
  // ...e as tarefas que esperavam na fila do pedido anterior não começam mais.
  if (input.message !== undefined) {
    for (const [id, { queued, ...spec }] of dynamic) if (queued) dynamic.set(id, spec);
  }
  let queue: QueuedToolCall[] = [];
  let handoff: PendingApproval['handoff'];
  /** Transferência que trouxe o agente atual nesta execução (entra no prompt dele). */
  let receivedHandoff: NonNullable<PendingApproval['handoff']> | undefined;
  let approvedCall: QueuedToolCall | undefined;

  const result = (status: RunResult['status'], pending: PendingApproval | null = null): RunResult => ({
    status,
    messages,
    activeAgentId: agent.id,
    pending,
    usage,
    modelUsage: [...byModel.values()],
    // Guarda os 50 especialistas mais recentes (nomes no histórico), sempre incluindo o ativo.
    agents: [...dynamic.values()].filter((spec, i, all) => i >= all.length - 50 || spec.id === agent.id),
    plan: status === 'completed' ? null : plan,
  });
  const runError = (code: RunErrorCode, message: string): CoreEvent => ({ type: 'run.error', code, message });

  yield { type: 'agent.active', agentId: agent.id, agentName: agent.name, ...(agent.operatorId ? { operatorId: agent.operatorId } : {}) };

  if (input.approval) {
    const pending = input.pending;
    if (!pending || pending.executionId !== input.approval.executionId) {
      yield runError('approval_not_found', 'Não há aprovação pendente com esse executionId.');
      return result('failed', pending ?? null);
    }
    queue = [...pending.queue];
    handoff = pending.handoff;
    const stale = input.approval.approved ? await staleApproval(pending) : null;
    if (input.approval.approved && !stale) {
      approvedCall = pending.call;
      queue.unshift(pending.call);
    } else {
      yield* settle(pending.call, 'rejected', {
        rejected: true,
        rejectedBy: stale ? 'system' : 'user',
        reason: stale ?? (input.approval.reason || 'O usuário recusou a execução.'),
      });
      await audit(pending.call, toolOf(pending.call), {
        decision: 'rejected',
        status: 'rejected',
        input: pending.call.input,
        ...(stale ? { error: stale } : {}),
        ...(input.approval.decidedBy ? { decidedBy: input.approval.decidedBy } : {}),
      });
      if (pending.call.toolName === 'propor_plano') {
        // Plano recusado: nada do mesmo passo segue (ex.: uma delegação já enfileirada).
        for (const rest of queue) yield* settle(rest, 'error', { error: 'Não executada: o usuário recusou o plano.' });
        queue = [];
        handoff = undefined;
      }
    }
  } else {
    if (input.pending) {
      // O usuário seguiu a conversa sem decidir: as chamadas pendentes não rodam.
      for (const call of [input.pending.call, ...input.pending.queue]) {
        yield* settle(call, 'rejected', {
          rejected: true,
          rejectedBy: 'user',
          reason: 'Não executada: o usuário enviou uma nova mensagem sem aprovar.',
        });
        await audit(call, toolOf(call), { decision: 'rejected', status: 'rejected', input: call.input });
      }
      handoff = input.pending.handoff;
    }
    if (!input.message?.trim()) {
      yield runError('bad_request', 'A mensagem está vazia.');
      return result('failed');
    }
    messages.push({ role: 'user', content: input.message });
  }

  let extraContext: unknown;
  try {
    extraContext = pod.context ? await pod.context(promptArgs) : undefined;
  } catch (error) {
    yield runError('internal_error', `Falha ao montar o contexto: ${errorMessage(error)}`);
    return result('failed');
  }

  let turns = 0;
  while (true) {
    while (queue.length > 0) {
      if (abortSignal?.aborted) {
        // Parar também vale para as tools que ainda nem começaram.
        for (const call of queue) {
          yield* settle(call, 'error', { error: 'Não executada: o usuário interrompeu.' });
          await audit(call, toolOf(call), { decision: 'failed', status: 'error', input: call.input, error: 'interrompida' });
        }
        yield runError('aborted', 'Execução cancelada.');
        return result('failed');
      }
      const call = queue.shift()!;
      // A aprovação vale para aquela chamada (identidade), uma vez só, mesmo que o provedor repita ids.
      const preApproved = call === approvedCall;
      if (preApproved) approvedCall = undefined;
      let outcome: CallOutcome;
      try {
        outcome = yield* processCall(call, preApproved);
      } catch (error) {
        // canExecute, refine assíncrono ou requiresApproval que lançam viram erro da tool.
        yield* settle(call, 'error', { error: errorMessage(error) });
        await audit(call, toolOf(call), { decision: 'failed', status: 'error', input: call.input, error: errorMessage(error) });
        traceUnrun(call, 'done');
        continue;
      }
      traceUnrun(call, outcome.type);
      if (outcome.type === 'pause') {
        const paused = toolOf(call);
        const pending: PendingApproval = {
          executionId: outcome.executionId,
          call,
          queue,
          createdAt: new Date().toISOString(),
          ...(paused ? { fingerprint: await fingerprintOf(paused) } : {}),
          ...(outcome.summary ? { summary: outcome.summary } : {}),
          ...(handoff ? { handoff } : {}),
        };
        yield completed('awaiting_approval');
        return result('awaiting_approval', pending);
      }
      if (outcome.type === 'handoff') {
        handoff = outcome.handoff;
        if (outcome.closeQueue) {
          // Depois de concluir, o especialista não age mais neste passo.
          for (const rest of queue.filter((q) => q.agentId === call.agentId)) {
            yield* settle(rest, 'error', { error: 'Não executada: a tarefa já foi concluída.' });
          }
          queue = queue.filter((q) => q.agentId !== call.agentId);
        }
      }
    }

    if (handoff) {
      const target = getAgent(handoff.targetAgentId);
      if (target) {
        agent = target;
        if (!handoff.quiet) receivedHandoff = handoff;
        yield {
          type: 'agent.active',
          agentId: agent.id,
          agentName: agent.name,
          ...(agent.operatorId ? { operatorId: agent.operatorId } : {}),
          fromAgentId: handoff.fromAgentId,
          ...(handoff.reason ? { reason: handoff.reason } : {}),
        };
      }
      handoff = undefined;
    }

    if (abortSignal?.aborted) {
      yield runError('aborted', 'Execução cancelada.');
      return result('failed');
    }
    if (turns >= pod.maxTurns) {
      yield runError('max_turns_exceeded', `Limite de ${pod.maxTurns} interações por mensagem atingido.`);
      return result('failed');
    }
    turns++;

    let calls: QueuedToolCall[];
    try {
      calls = yield* modelStep(agent, extraContext);
    } catch (error) {
      if (abortSignal?.aborted) {
        yield runError('aborted', 'Execução cancelada.');
      } else {
        yield runError('provider_error', errorMessage(error));
      }
      return result('failed');
    }
    if (calls.length === 0) break;
    queue = calls;
  }

  yield completed('completed');
  return result('completed');

  // --- funções internas -----------------------------------------------------

  function toolSpanAttributes(call: QueuedToolCall): TelemetryAttributes {
    const operatorId = getAgent(call.agentId)?.operatorId;
    return {
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': call.toolName,
      'gen_ai.tool.call.id': call.toolCallId,
      'dolfinhos.agent.id': call.agentId,
      ...(operatorId ? { 'dolfinhos.operator.id': operatorId } : {}),
    };
  }

  /** Roda a ferramenta num span ativo: o que a aplicação medir lá dentro fica como filho. */
  function runTraced<T>(call: QueuedToolCall, decision: string, fn: () => Promise<T>) {
    traced.set(call.toolCallId, { ran: true });
    return withSpan(input.tracer, `execute_tool ${call.toolName}`, { ...toolSpanAttributes(call), 'dolfinhos.tool.decision': decision }, async (span) => {
      const output = await fn();
      span?.setAttribute('dolfinhos.tool.status', 'success');
      return output;
    });
  }

  /** Chamada que não chegou a rodar (barrada, inválida, esperando aprovação): um span curto com o motivo. */
  function traceUnrun(call: QueuedToolCall, outcome: CallOutcome['type']) {
    const info = traced.get(call.toolCallId);
    traced.delete(call.toolCallId);
    if (!input.tracer || info?.ran || outcome === 'handoff') return;
    const span = startSpan(input.tracer, `execute_tool ${call.toolName}`, toolSpanAttributes(call))!;
    const status = outcome === 'pause' ? 'awaiting_approval' : (info?.status ?? 'error');
    span.setAttributes({ 'dolfinhos.tool.status': status, ...(info?.decision ? { 'dolfinhos.tool.decision': info.decision } : {}) });
    span.end();
  }

  function completed(status: 'completed' | 'awaiting_approval'): CoreEvent {
    return { type: 'run.completed', status, usage: { ...usage }, durationMs: Date.now() - started };
  }

  /** Tools que o agente pode ver: as que a política não nega de antemão. */
  async function toolsFor(owner: AgentConfig<TCtx>) {
    let tools = allowedTools.get(owner.id);
    if (!tools) {
      tools = [];
      for (const tool of owner.tools ?? []) {
        if ((await policyFor(tool)).mode !== 'deny') tools.push(tool);
      }
      allowedTools.set(owner.id, tools);
    }
    return tools;
  }

  function policyFor(tool: DolfinhosTool<TCtx>, call?: { value: unknown }): Promise<PolicyDecision> {
    if (tool.internal) {
      // Orquestração não depende de regra da aplicação ou da empresa; só do próprio requiresApproval.
      return Promise.resolve(tool.requiresApproval === true ? { mode: 'ask', floor: 'ask', rule: `tool:${tool.name}:aprovacao` } : { mode: 'auto', rule: 'interno' });
    }
    const layers = [DEFAULT_POLICIES as PolicyRule<TCtx>[], toolRules(tool) as PolicyRule<TCtx>[], ...(input.policies ?? [])];
    return decideWithTenant(layers, input.tenantPolicies, capabilityInfo(tool), ctx, call);
  }

  async function audit(
    call: QueuedToolCall,
    tool: DolfinhosTool<TCtx> | undefined,
    entry: Pick<AuditEntry, 'decision' | 'status' | 'input'> & { rule?: string; error?: string; decidedBy?: Actor },
  ) {
    note(call.toolCallId, { decision: entry.decision });
    if (!input.onAudit || !tool) return;
    const info = capabilityInfo(tool);
    const operatorId = getAgent(call.agentId)?.operatorId;
    try {
      await input.onAudit({
        at: new Date().toISOString(),
        agentId: call.agentId,
        ...(operatorId ? { operatorId } : {}),
        toolCallId: call.toolCallId,
        capability: info.name,
        kind: info.kind,
        risk: info.risk,
        ...entry,
      });
    } catch {
      // Falha ao auditar não interrompe a conversa; o servidor registra o erro.
    }
  }

  /** Motivo para uma aprovação não valer mais (vencida ou capacidade mudada), ou null. */
  async function staleApproval(pending: PendingApproval): Promise<string | null> {
    // shortcut: pedidos salvos antes destes campos passam sem conferência; somem sozinhos quando forem decididos.
    if (pending.createdAt && Date.now() - Date.parse(pending.createdAt) > pod.approvalTtlMs) {
      return 'A aprovação venceu: o pedido é antigo demais. Se ainda fizer sentido, peça de novo.';
    }
    const tool = toolOf(pending.call);
    if (pending.fingerprint && tool && (await fingerprintOf(tool)) !== pending.fingerprint) {
      return 'A ação mudou desde o pedido (tipo, risco ou parâmetros). Peça a aprovação de novo.';
    }
    return null;
  }

  function toolOf(call: QueuedToolCall) {
    return getAgent(call.agentId)?.tools?.find((t) => t.name === call.toolName);
  }

  /** Agente fixo do pod ou especialista criado nesta sessão. */
  function getAgent(id: string): AgentConfig<TCtx> | undefined {
    const fixed = pod.agents.get(id);
    if (fixed) return fixed;
    const spec = dynamic.get(id);
    if (!spec || !pod.orchestration) return undefined;
    let worker = workers.get(id);
    if (!worker) {
      worker = buildWorker(pod, spec);
      workers.set(id, worker);
    }
    return worker;
  }

  /** O que este contexto pode usar do catálogo (a política não nega). */
  function catalogFor(): Promise<CatalogEntry[]> {
    catalogCache ??= (async () => {
      const entries: CatalogEntry[] = [];
      for (const tool of pod.catalog) {
        if ((await policyFor(tool)).mode === 'deny') continue;
        const info = capabilityInfo(tool);
        entries.push({ ...info, ...(tool.title ? { title: tool.title } : {}), description: tool.description });
      }
      return entries;
    })();
    return catalogCache;
  }

  /**
   * O plano aprovado cobre esta ação? Só cobre o "pergunta" genérico da
   * política: nunca um piso (`requiresApproval`), nunca um "pergunta" que
   * depende dos dados da chamada (valor acima do limite) e, salvo opção da
   * aplicação, nunca risco alto. Se cobrir, consome um uso.
   */
  async function takeFromPlan(tool: DolfinhosTool<TCtx>, decision: PolicyDecision): Promise<string | undefined> {
    if (!plan || !Object.hasOwn(plan.remaining, tool.name)) return undefined;
    const info = capabilityInfo(tool);
    const left = plan.remaining[tool.name]!;
    if (!plan.covers.includes(info.kind) || left <= 0) return undefined;
    if (decision.floor === 'ask') return undefined;
    if (info.risk === 'high' && !pod.orchestration?.planCoversHighRisk) return undefined;
    if ((await policyFor(tool)).mode !== 'ask') return undefined; // o "pergunta" veio de uma condição sobre os dados
    plan = { ...plan, remaining: { ...plan.remaining, [tool.name]: left - 1 } };
    return `plano:${plan.id}`;
  }

  /** Aplica o efeito de uma tool do orquestrador e devolve ao modelo só o resultado legível. */
  async function* applyDirective(
    call: QueuedToolCall,
    owner: AgentConfig<TCtx>,
    value: Directive,
  ): AsyncGenerator<CoreEvent, CallOutcome> {
    if ('spawn' in value) {
      const orchestration = pod.orchestration;
      if (!orchestration) throw new Error('Este assistente não cria especialistas.');
      if (spawnedThisRun >= orchestration.maxWorkers) throw new Error('Limite de especialistas deste pedido atingido.');
      let n = Math.max(0, ...[...dynamic.keys()].map((id) => Number(id.split('-').pop()) || 0)) + 1;
      while (dynamic.has(`especialista-${n}`) || pod.agents.has(`especialista-${n}`)) n++;
      spawnedThisRun++;
      // Já há um especialista assumindo neste passo: este espera a vez, na ordem pedida.
      const queued = handoff?.quiet === true;
      const spec: DynamicAgentSpec = { ...value.spawn, id: `especialista-${n}`, parentId: owner.id, ...(queued ? { queued: true } : {}) };
      dynamic.set(spec.id, spec);
      yield* settle(call, 'success', {
        especialista: spec.name,
        objetivo: spec.objective,
        acoes: spec.capabilities,
        ...(queued ? { na_fila: true, aviso: 'Começa quando o especialista anterior concluir, ainda nesta resposta.' } : {}),
      });
      if (queued) return { type: 'done' };
      return { type: 'handoff', handoff: { targetAgentId: spec.id, fromAgentId: owner.id, reason: spec.objective, quiet: true } };
    }
    if ('complete' in value) {
      const spec = dynamic.get(owner.id);
      const parentId = spec?.parentId ?? pod.entryAgentId;
      const work = actionsOf(owner);
      if (spec && work && work.tried === 0 && !spec.nudged) {
        // Uma vez só: na segunda, conclui com o aviso de que nada mudou.
        dynamic.set(owner.id, { ...spec, nudged: true });
        throw new Error(
          `Você não chamou nenhuma das suas ações de alteração (${work.names.join(', ')}). ` +
            'Chame a que a tarefa pede: elas estão disponíveis para você. Se algo impede, chame concluir_tarefa de novo dizendo o motivo em "pendente".',
        );
      }
      const changes = work?.succeeded ?? null;
      yield* settle(call, 'success', {
        concluido: true,
        resumo: value.complete.summary,
        ...(value.complete.pending ? { pendente: value.complete.pending } : {}),
        ...(changes === 0
          ? { alteracoes: 0, aviso: `${owner.name} concluiu sem nenhuma alteração feita com sucesso. Se a tarefa pedia mudanças, nada mudou: não diga ao usuário que foi feito.` }
          : changes !== null
            ? { alteracoes: changes }
            : {}),
      });
      const next = [...dynamic.values()].find((spec) => spec.queued && spec.parentId === parentId);
      if (next) {
        const { queued: _, ...started } = next;
        dynamic.set(next.id, started);
        return { type: 'handoff', handoff: { targetAgentId: next.id, fromAgentId: owner.id, reason: next.objective, quiet: true }, closeQueue: true };
      }
      return { type: 'handoff', handoff: { targetAgentId: parentId, fromAgentId: owner.id, reason: 'tarefa concluída', quiet: true }, closeQueue: true };
    }
    const remaining: Record<string, number> = {};
    for (const step of value.plan.steps) {
      for (const name of step.capabilities) remaining[name] = (Object.hasOwn(remaining, name) ? remaining[name]! : 0) + step.times;
    }
    plan = {
      id: generateId(),
      ...(value.plan.summary ? { summary: value.plan.summary } : {}),
      steps: value.plan.steps,
      remaining,
      covers: pod.orchestration?.planCovers ?? ['create', 'update', 'action'],
    };
    yield* settle(call, 'success', { plano_aprovado: true, passos: value.plan.steps.length });
    return { type: 'done' };
  }

  /**
   * Ações de alteração deste especialista: quantas ele chamou e quantas deram
   * certo. `null` quando ele só tem consultas: aí não há o que contar.
   */
  function actionsOf(owner: AgentConfig<TCtx>): { names: string[]; tried: number; succeeded: number } | null {
    const names = (owner.tools ?? []).filter((t) => capabilityInfo(t).kind !== 'read').map((t) => t.name);
    if (names.length === 0) return null;
    const actions = new Set(names);
    const calls = new Set<string>();
    let tried = 0;
    let succeeded = 0;
    for (const message of messages) {
      if (message.role === 'assistant' && agentOf(message) === owner.id && typeof message.content !== 'string') {
        for (const part of message.content) if (part.type === 'tool-call' && actions.has(part.toolName)) calls.add(part.toolCallId);
      }
      if (message.role !== 'tool') continue;
      for (const part of message.content) {
        if (part.type !== 'tool-result' || !calls.has(part.toolCallId)) continue;
        tried++;
        if ((part.providerOptions?.dolfinhos as { status?: string } | undefined)?.status === 'success') succeeded++;
      }
    }
    return { names, tried, succeeded };
  }

  /** Erro de ação que o agente não tem, dizendo o caminho certo (não é falta de permissão). */
  function unavailableMessage(owner: AgentConfig<TCtx>, toolName: string): string {
    const worker = dynamic.has(owner.id);
    if (worker && ORCHESTRATION_TOOLS.has(toolName)) {
      return `${toolName} indisponível: você é o especialista desta tarefa. Use as suas ações e termine com concluir_tarefa.`;
    }
    if (pod.catalog.some((t) => t.name === toolName)) {
      if (worker) return `${toolName} indisponível: não está entre as ações desta tarefa. Faça o que der com as suas e conte em "pendente" do concluir_tarefa o que precisa dela.`;
      if (owner.tools?.some((t) => t.name === 'delegar_tarefa')) {
        return `${toolName} indisponível para você, mas não é falta de permissão: ela roda por especialista. Chame delegar_tarefa com capacidades: ["${toolName}"].`;
      }
    }
    return `Tool "${toolName}" indisponível para este agente.`;
  }

  function* settle(
    call: QueuedToolCall,
    status: 'success' | 'error' | 'rejected',
    output: unknown,
    artifact?: Artifact,
  ): Generator<CoreEvent, void> {
    const value = limitSize(toJsonValue(output));
    note(call.toolCallId, { status });
    messages.push({
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          output: { type: 'json', value },
          // O artefato fica guardado junto para o histórico; o modelo vê só `value`.
          providerOptions: { dolfinhos: { status, ...(artifact ? { artifact: toJsonValue(artifact) } : {}) } },
        },
      ],
    });
    const title = getAgent(call.agentId)?.tools?.find((t) => t.name === call.toolName)?.title;
    yield {
      type: 'tool.result',
      agentId: call.agentId,
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      ...(title ? { title } : {}),
      status,
      output: value,
      ...(artifact ? { artifact } : {}),
    };
  }

  async function* processCall(call: QueuedToolCall, approvedByUser: boolean): AsyncGenerator<CoreEvent, CallOutcome> {
    let preApproved = approvedByUser;
    // Quem aprovou esta chamada, quando não foi o dono da sessão (caixa de aprovações).
    const decider = approvedByUser && input.approval?.decidedBy ? { decidedBy: input.approval.decidedBy } : {};
    const owner = getAgent(call.agentId) ?? agent;

    if (call.toolName.startsWith(HANDOFF_PREFIX)) {
      const targetId = call.toolName.slice(HANDOFF_PREFIX.length);
      if (!owner.handoffs?.includes(targetId)) {
        yield* settle(call, 'error', { error: `Transferência para "${targetId}" não permitida.` });
        return { type: 'done' };
      }
      const reason = (call.input as { reason?: unknown } | null)?.reason;
      // Resultado só para o modelo; a UI acompanha pelo agent.active.
      messages.push({
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: call.toolCallId,
            toolName: call.toolName,
            output: { type: 'json', value: { transferred_to: targetId } },
          },
        ],
      });
      return {
        type: 'handoff',
        handoff: {
          targetAgentId: targetId,
          fromAgentId: owner.id,
          ...(typeof reason === 'string' && reason ? { reason } : {}),
        },
      };
    }

    const tool = (await toolsFor(owner)).find((t) => t.name === call.toolName);
    if (!tool) {
      const hidden = owner.tools?.find((t) => t.name === call.toolName);
      if (hidden) {
        // Existe no agente, mas a política nega agora (ex.: permissão revogada entre a pausa e a aprovação).
        const denied = await policyFor(hidden, { value: call.input });
        const reason = denied.reason ?? 'Esta ação não é permitida aqui.';
        yield* settle(call, 'error', { denied: true, reason });
        await audit(call, hidden, { decision: 'denied', status: 'denied', input: call.input, ...(denied.rule ? { rule: denied.rule } : {}) });
        return { type: 'done' };
      }
      yield* settle(call, 'error', { error: unavailableMessage(owner, call.toolName) });
      return { type: 'done' };
    }

    const parsed = await tool.parameters.safeParseAsync(call.input);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(raiz)'}: ${i.message}`).join('; ');
      yield* settle(call, 'error', { error: `Parâmetros inválidos. ${issues}` });
      return { type: 'done' };
    }

    const decision = await policyFor(tool, { value: parsed.data });
    if (decision.mode === 'deny') {
      const reason = decision.reason ?? 'Esta ação não é permitida aqui.';
      yield* settle(call, 'error', { denied: true, reason });
      await audit(call, tool, { decision: 'denied', status: 'denied', input: parsed.data, ...(decision.rule ? { rule: decision.rule } : {}) });
      return { type: 'done' };
    }

    if (owner.maxActions && capabilityInfo(tool).kind !== 'read') {
      const done = actionsBy.get(owner.id) ?? 0;
      if (done >= owner.maxActions) {
        const reason = `Limite de ${owner.maxActions} ações por vez atingido. Conclua a tarefa e diga o que ficou faltando.`;
        yield* settle(call, 'error', { denied: true, reason });
        await audit(call, tool, { decision: 'denied', status: 'denied', input: parsed.data, error: reason });
        return { type: 'done' };
      }
      actionsBy.set(owner.id, done + 1);
    }

    // Um plano aprovado vale como aprovação para as ações que ele listou.
    const planRule = !preApproved && decision.mode === 'ask' ? await takeFromPlan(tool, decision) : undefined;
    if (planRule) {
      decision.rule = planRule;
      preApproved = true;
    }

    if (!preApproved && decision.mode === 'ask') {
      const executionId = generateId();
      // Um resumo que falha não pode impedir o pedido de aprovação.
      const summary = tool.approvalSummary
        ? await Promise.resolve()
            .then(() => tool.approvalSummary!(parsed.data, ctx))
            .catch(() => undefined)
        : undefined;
      yield {
        type: 'tool.approval_required',
        agentId: owner.id,
        executionId,
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        ...(tool.title ? { title: tool.title } : {}),
        args: parsed.data,
        description: tool.description,
        ...(summary ? { summary } : {}),
        ...screenInfo(tool, parsed.data),
      };
      return { type: 'pause', executionId, ...(summary ? { summary } : {}) };
    }

    yield {
      type: 'tool.calling',
      agentId: owner.id,
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      ...(tool.title ? { title: tool.title } : {}),
      args: parsed.data,
      ...screenInfo(tool, parsed.data),
    };
    let idempotencyKey: string | undefined;
    if (capabilityInfo(tool).kind !== 'read') {
      const what = JSON.stringify([call.toolName, parsed.data]);
      const n = (repeats.get(what) ?? 0) + 1;
      repeats.set(what, n);
      idempotencyKey = await sha256(JSON.stringify([idempotencyScope, what, n]));
    }
    try {
      const output = await runTraced(call, preApproved ? 'approved' : 'auto', async () =>
        tool.execute(parsed.data, ctx, {
          ...(idempotencyKey ? { idempotencyKey } : {}),
          agentId: owner.id,
          ...(owner.operatorId ? { operatorId: owner.operatorId } : {}),
          toolCallId: call.toolCallId,
          screen,
          ...(abortSignal ? { abortSignal } : {}),
          catalog: catalogFor,
        }),
      );
      if (isDirective(output)) {
        const outcome = yield* applyDirective(call, owner, output[DIRECTIVE]);
        await audit(call, tool, { decision: preApproved ? 'approved' : 'auto', status: 'success', input: parsed.data, ...(decision.rule ? { rule: decision.rule } : {}), ...decider });
        return outcome;
      }
      if (isWithArtifact(output)) yield* settle(call, 'success', output.output, output[ARTIFACT]);
      else yield* settle(call, 'success', output);
      await audit(call, tool, { decision: preApproved ? 'approved' : 'auto', status: 'success', input: parsed.data, ...(decision.rule ? { rule: decision.rule } : {}), ...decider });
    } catch (error) {
      yield* settle(call, 'error', { error: errorMessage(error) });
      await audit(call, tool, {
        ...decider,
        decision: preApproved ? 'approved' : 'auto',
        status: 'error',
        input: parsed.data,
        error: errorMessage(error),
        ...(decision.rule ? { rule: decision.rule } : {}),
      });
    }
    return { type: 'done' };
  }

  async function* modelStep(current: AgentConfig<TCtx>, contextData: unknown): AsyncGenerator<CoreEvent, QueuedToolCall[]> {
    const tools: ToolSet = {};
    for (const tool of await toolsFor(current)) {
      tools[tool.name] = aiTool({ description: capabilityDescription(tool), inputSchema: modelInputSchema(tool.parameters) });
    }
    for (const targetId of current.handoffs ?? []) {
      const target = getAgent(targetId)!;
      tools[handoffToolName(targetId)] = aiTool({
        description: `Transfere a conversa para o agente "${target.name}".${target.description ? ` ${target.description}` : ''}`,
        inputSchema: HANDOFF_SCHEMA,
      });
    }

    // Especialista vê só o pedido e o próprio trabalho; os demais veem o dos especialistas como registro, não como chamadas suas.
    const window = dynamic.has(current.id)
      ? { messages: ownHistory(messages, current.id), cut: 0 }
      : (({ messages: recent, cut }) => ({ messages: workersAsText(recent, (id) => dynamic.has(id), (id) => getAgent(id)?.name ?? id), cut }))(
          historyWindow(messages, pod.maxHistoryMessages, pod.keepMainRequest),
        );
    const model = await resolveValue(current.model, promptArgs);
    const modelId = typeof model === 'string' ? model : `${model.provider}:${model.modelId}`;
    const stream = streamText({
      ...(current.settings ? await resolveValue(current.settings, promptArgs) : {}),
      model,
      instructions: await buildSystemPrompt(current, contextData, window.cut),
      messages: endingInTurn(withoutHandoffs(window.messages)),
      ...(Object.keys(tools).length > 0 ? { tools } : {}),
      stopWhen: stepCountIs(1),
      ...(abortSignal ? { abortSignal } : {}),
      onError: () => {}, // erros chegam pelo fullStream e viram run.error
    });

    const calls: QueuedToolCall[] = [];
    for await (const part of stream.fullStream) {
      switch (part.type) {
        case 'text-delta':
          if (part.text) yield { type: 'text.delta', agentId: current.id, chunk: part.text };
          break;
        case 'tool-call':
          if (!part.providerExecuted) {
            calls.push({ agentId: current.id, toolCallId: part.toolCallId, toolName: part.toolName, input: part.input });
          }
          break;
        case 'finish':
        {
          const input = part.totalUsage.inputTokens ?? 0;
          const output = part.totalUsage.outputTokens ?? 0;
          const cached = part.totalUsage.inputTokenDetails?.cacheReadTokens ?? 0;
          usage.inputTokens += input;
          usage.outputTokens += output;
          usage.cachedInputTokens = (usage.cachedInputTokens ?? 0) + cached;
          usage.totalTokens = usage.inputTokens + usage.outputTokens;
          const key = `${modelId}\u0000${current.operatorId ?? ''}`;
          const entry = byModel.get(key) ?? { model: modelId, calls: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, ...(current.operatorId ? { operatorId: current.operatorId } : {}) };
          entry.calls += 1;
          entry.inputTokens += input;
          entry.cachedInputTokens += cached;
          entry.outputTokens += output;
          byModel.set(key, entry);
          break;
        }
        case 'error':
          throw part.error;
      }
    }

    const response = await stream.response;
    // Guarda só o que o modelo produziu; resultados de tools são do Dolfinhos.
    // A marca `dolfinhos.agentId` é ignorada pelos provedores e serve ao transcript.
    for (const message of response.messages) {
      if (message.role === 'assistant') {
        messages.push({ ...message, providerOptions: { ...message.providerOptions, dolfinhos: { agentId: current.id } } });
      }
    }
    return calls;
  }

  async function buildSystemPrompt(current: AgentConfig<TCtx>, contextData: unknown, cut: number) {
    const sections: string[] = [];
    const shared = await resolvePrompt(pod.instructions, promptArgs);
    if (shared) sections.push(shared);
    if (input.instructions) sections.push(`## Preferências desta empresa\n${input.instructions}`);
    sections.push((await resolvePrompt(current.systemPrompt, promptArgs)) ?? '');

    if (receivedHandoff && receivedHandoff.targetAgentId === current.id) {
      const from = getAgent(receivedHandoff.fromAgentId)?.name ?? receivedHandoff.fromAgentId;
      sections.push(
        `## Você assumiu esta conversa\nO agente "${from}" transferiu a conversa para você` +
          (receivedHandoff.reason ? ` (motivo: ${receivedHandoff.reason})` : '') +
          '. Você é quem atende agora: resolva o último pedido do usuário com as suas ferramentas, ' +
          'sem dizer que vai transferir ou encaminhar.',
      );
    }

    if (current.handoffs?.length) {
      const lines = current.handoffs.map((id) => {
        const target = getAgent(id)!;
        return `- ${handoffToolName(id)}: ${target.name}${target.description ? ` — ${target.description}` : ''}`;
      });
      sections.push(
        `## Transferências\nQuando o pedido for de outro especialista, chame a ferramenta de transferência em vez de responder:\n${lines.join('\n')}`,
      );
    }

    if (cut > 0) {
      sections.push(
        `## Histórico cortado\nAs ${cut} mensagens mais antigas desta conversa ficaram de fora por limite de tamanho` +
          (pod.keepMainRequest ? ' (a mensagem mais longa do usuário entre elas foi mantida no começo)' : '') +
          '. Se faltar algum dado delas, diga o que falta e peça ao usuário; não suponha.',
      );
    }

    if (contextData !== undefined && contextData !== null) {
      const body = typeof contextData === 'string' ? contextData : '```json\n' + JSON.stringify(contextData, null, 2) + '\n```';
      sections.push(`## Contexto da aplicação\nDados carregados pelo sistema com as permissões do usuário.\n${body}`);
    }

    if (Object.keys(screen).length > 0) {
      sections.push(
        '## Tela atual do usuário\nInformado pela interface para você saber o que o usuário está vendo. ' +
          'Não use estes dados como prova de permissão.\n```json\n' +
          JSON.stringify(screen, null, 2) +
          '\n```',
      );
    }
    return sections.filter(Boolean).join('\n\n');
  }
}

/** Consome o gerador do `runPod`, repassando eventos, e devolve o resultado. */
export async function drainRun(
  run: AsyncGenerator<CoreEvent, RunResult>,
  onEvent: (event: CoreEvent) => void | Promise<void>,
): Promise<RunResult> {
  while (true) {
    const next = await run.next();
    if (next.done) return next.value;
    await onEvent(next.value);
  }
}

/** sha256 do que define a capacidade para quem aprova: nome, tipo, risco e schema de entrada. */
function fingerprintOf(tool: DolfinhosTool<any>): Promise<string> {
  return sha256(JSON.stringify([capabilityInfo(tool), toolJsonSchema(tool.parameters)]));
}

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const MAX_TOOL_OUTPUT = 16_000;

/** Saída de tool grande demais vira um trecho, para não estourar o contexto do modelo. */
function limitSize(value: JSONValue): JSONValue {
  const text = JSON.stringify(value);
  if (text.length <= MAX_TOOL_OUTPUT) return value;
  return { truncated: true, preview: text.slice(0, MAX_TOOL_OUTPUT) };
}

/** Ferramentas do chefe: um especialista não as usa. */
const ORCHESTRATION_TOOLS = new Set(['buscar_capacidades', 'delegar_tarefa', 'propor_plano', 'acionar_operador', 'propor_operador']);

/** Agente que gerou uma mensagem do assistente (marca gravada pelo `runPod`). */
const agentOf = (message: ModelMessage) => (message.providerOptions?.dolfinhos as { agentId?: string } | undefined)?.agentId;

const textOf = (message: ModelMessage) =>
  typeof message.content === 'string' ? message.content : message.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n');

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * Histórico de um especialista: o pedido do usuário e só as chamadas e os
 * resultados dele. Sem as chamadas do chefe, que ele tomaria como suas
 * ("já tentei e deu indisponível"). A tarefa vai nas instruções do sistema.
 */
export function ownHistory(messages: ModelMessage[], agentId: string): ModelMessage[] {
  const users = messages.filter((m) => m.role === 'user').slice(-10).map(textOf);
  const last = users.at(-1) ?? '';
  const main = users.reduce((a, b) => (b.length > a.length ? b : a), '');
  const request =
    main !== last && main.trim().length >= 200
      ? `Pedido principal do usuário:\n${clip(main, MAX_KEPT_REQUEST)}\n\nÚltima mensagem do usuário:\n${clip(last, MAX_KEPT_REQUEST)}`
      : `Mensagem do usuário:\n${clip(last, MAX_KEPT_REQUEST)}`;
  const out: ModelMessage[] = [{ role: 'user', content: `[Contexto da conversa. A sua tarefa está nas instruções do sistema.]\n${request}` }];
  const calls = new Set<string>();
  for (const message of messages) {
    if (message.role === 'assistant' && agentOf(message) === agentId) {
      out.push(message);
      if (typeof message.content !== 'string') for (const part of message.content) if (part.type === 'tool-call') calls.add(part.toolCallId);
    } else if (message.role === 'tool') {
      const content = message.content.filter((part) => part.type === 'tool-result' && calls.has(part.toolCallId));
      if (content.length) out.push({ ...message, content });
    }
  }
  return out;
}

/**
 * Histórico para quem não é especialista: o trabalho dos especialistas vira
 * um registro em texto, para o chefe não tomar as chamadas deles como suas
 * (e passar a chamar direto ações que só eles têm).
 */
export function workersAsText(messages: ModelMessage[], isWorker: (agentId: string) => boolean, nameOf: (agentId: string) => string): ModelMessage[] {
  const out: ModelMessage[] = [];
  const workerCalls = new Map<string, string>();
  for (const message of messages) {
    const agentId = message.role === 'assistant' ? agentOf(message) : undefined;
    if (agentId && isWorker(agentId)) {
      const lines: string[] = [];
      if (typeof message.content === 'string') lines.push(message.content);
      else {
        for (const part of message.content) {
          if (part.type === 'text' && part.text.trim()) lines.push(part.text);
          if (part.type === 'tool-call') {
            workerCalls.set(part.toolCallId, agentId);
            lines.push(`chamou ${part.toolName} ${clip(JSON.stringify(part.input ?? {}), 300)}`);
          }
        }
      }
      if (lines.length) out.push({ role: 'assistant', content: `[Registro: ${nameOf(agentId)} (especialista, não você)]\n${lines.join('\n')}` });
      continue;
    }
    if (message.role === 'tool') {
      const own = message.content.filter((part) => !(part.type === 'tool-result' && workerCalls.has(part.toolCallId)));
      const notes = message.content.flatMap((part) => {
        if (part.type !== 'tool-result' || !workerCalls.has(part.toolCallId)) return [];
        const value = 'value' in part.output ? part.output.value : part.output;
        const max = part.toolName === 'concluir_tarefa' ? 8000 : 500;
        return [`[Registro: ${nameOf(workerCalls.get(part.toolCallId)!)} (especialista, não você)]\nresultado de ${part.toolName}: ${clip(JSON.stringify(value), max)}`];
      });
      if (own.length) out.push(own.length === message.content.length ? message : { ...message, content: own });
      for (const note of notes) out.push({ role: 'assistant', content: note });
      continue;
    }
    out.push(message);
  }
  return out;
}

/** Tamanho máximo da mensagem do usuário mantida fora da janela. */
const MAX_KEPT_REQUEST = 20_000;

/**
 * O que vai para o modelo: a janela recente e, se ela cortou mensagens, a
 * mais longa do usuário entre as cortadas (em geral o pedido com o conteúdo,
 * antes de respostas curtas como "sim"). Mensagens curtas não são mantidas.
 */
export function historyWindow(messages: ModelMessage[], max: number, keepMainRequest = true): { messages: ModelMessage[]; cut: number } {
  const recent = recentWindow(messages, max);
  const cut = messages.length - recent.length;
  if (cut === 0 || !keepMainRequest) return { messages: recent, cut };
  let main = '';
  for (const message of messages.slice(0, cut)) {
    if (message.role !== 'user') continue;
    const text = typeof message.content === 'string' ? message.content : message.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n');
    if (text.length > main.length) main = text;
  }
  if (main.trim().length < 200) return { messages: recent, cut };
  const body = main.length > MAX_KEPT_REQUEST ? `${main.slice(0, MAX_KEPT_REQUEST)}…` : main;
  return {
    messages: [{ role: 'user', content: `[Mensagem anterior desta conversa, mantida porque o histórico foi cortado]\n${body}` }, ...recent],
    cut,
  };
}

/**
 * Últimas `max` mensagens, começando numa mensagem do usuário para nunca
 * separar uma chamada de tool do seu resultado.
 */
export function recentWindow(messages: ModelMessage[], max: number): ModelMessage[] {
  if (messages.length <= max) return messages;
  for (let i = messages.length - max; i < messages.length; i++) {
    if (messages[i]!.role === 'user') return messages.slice(i);
  }
  // Uma única rodada maior que a janela: manda inteira a partir do último usuário.
  const lastUser = messages.findLastIndex((m) => m.role === 'user');
  return lastUser === -1 ? messages : messages.slice(lastUser);
}

/**
 * Os Claude atuais recusam conversa que termina em mensagem do assistente. É o que sobra quando o
 * trabalho dos especialistas vira registro ou quando a chamada de transferência sai do histórico.
 */
export function endingInTurn(messages: ModelMessage[]): ModelMessage[] {
  if (messages.at(-1)?.role !== 'assistant') return messages;
  return [...messages, { role: 'user', content: '[Aviso do sistema, não é uma mensagem do usuário] O que está acima já aconteceu. Continue daqui e atenda o último pedido do usuário, sem comentar este aviso.' }];
}

/**
 * Histórico como o modelo vê: sem as chamadas de transferência e seus
 * resultados. Elas são roteamento; mantidas, o agente que recebe a conversa
 * tende a se achar quem transferiu e responde "vou encaminhar" em vez de agir.
 */
export function withoutHandoffs(messages: ModelMessage[]): ModelMessage[] {
  const out: ModelMessage[] = [];
  for (const message of messages) {
    if ((message.role === 'assistant' || message.role === 'tool') && typeof message.content !== 'string') {
      const content = (message.content as Array<{ type: string; toolName?: string }>).filter(
        (part) => !((part.type === 'tool-call' || part.type === 'tool-result') && part.toolName?.startsWith(HANDOFF_PREFIX)),
      );
      if (content.length === 0) continue;
      if (content.length !== message.content.length) {
        out.push({ ...message, content } as ModelMessage);
        continue;
      }
    }
    out.push(message);
  }
  return out;
}

/** Acrescenta um resultado de erro para cada tool-call sem resultado (exceto as pendentes de aprovação). */
export function closeOrphanCalls(history: ModelMessage[], pending?: PendingApproval | null): ModelMessage[] {
  const answered = new Set<string>();
  for (const message of history) {
    if (message.role !== 'tool') continue;
    for (const part of message.content) if (part.type === 'tool-result') answered.add(part.toolCallId);
  }
  if (pending) for (const call of [pending.call, ...pending.queue]) answered.add(call.toolCallId);

  const out: ModelMessage[] = [];
  for (const message of history) {
    out.push(message);
    if (message.role !== 'assistant' || typeof message.content === 'string') continue;
    for (const part of message.content) {
      if (part.type !== 'tool-call' || part.providerExecuted || answered.has(part.toolCallId)) continue;
      out.push({
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            output: { type: 'json', value: { error: 'A execução foi interrompida antes de terminar.' } },
            providerOptions: { dolfinhos: { status: 'error' } },
          },
        ],
      });
    }
  }
  return out;
}

function toJsonValue(value: unknown): JSONValue {
  if (value === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(value)) as JSONValue;
  } catch {
    return String(value);
  }
}

/** Mensagem de erro para a pessoa, sem nada que pareça chave de API. */
function errorMessage(error: unknown) {
  return redactSecrets(error instanceof Error ? error.message : String(error));
}
