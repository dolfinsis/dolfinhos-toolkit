import type { CapabilityKind, DolfinhosTool, RiskLevel } from './tool.js';

/**
 * Quem pede a ação. Um usuário age pela tela ou pelo painel; um serviço é um
 * bot, um job ou uma automação, com escopo próprio.
 */
export type Actor =
  | { type: 'user'; id: string; tenantId?: string | null; name?: string; roles?: string[] }
  | { type: 'service'; id: string; tenantId?: string | null; name?: string; roles?: string[]; scopes?: string[] };

/** Onde a conversa ou chamada acontece: painel da aplicação, bot de cliente, tarefa em segundo plano, MCP... */
export type Channel = 'app' | 'bot' | 'task' | 'api' | 'mcp' | (string & {});

/** O que a IA pode fazer com uma capacidade. */
export type PolicyMode = 'auto' | 'ask' | 'deny';

type OneOrMany<T> = T | T[];

export interface PolicyMatch {
  /** Nomes de capacidade; aceita `*` no fim (`excluir_*`). */
  capability?: OneOrMany<string>;
  kind?: OneOrMany<CapabilityKind>;
  risk?: OneOrMany<RiskLevel>;
  tag?: OneOrMany<string>;
  entity?: OneOrMany<string>;
  channel?: OneOrMany<string>;
  actorType?: Actor['type'];
  role?: OneOrMany<string>;
}

/**
 * Regra serializável: é o formato que cada empresa grava no banco para
 * ajustar o comportamento sem mexer no código.
 */
export interface PolicyRuleData {
  id?: string;
  description?: string;
  match?: PolicyMatch;
  mode: PolicyMode;
  /** Explicação mostrada ao modelo quando a regra nega. */
  reason?: string;
  /**
   * Encerra a decisão: camadas seguintes não mudam o resultado. Use na
   * aplicação para o que nenhuma empresa pode afrouxar (permissões, canais).
   */
  final?: boolean;
}

export interface PolicyRule<TCtx = unknown> extends PolicyRuleData {
  /**
   * Quando esta regra decide, a empresa pode trocar o modo por um mais
   * permissivo. Sem isso, as regras da empresa só restringem.
   */
  tenantOverridable?: boolean;
  /**
   * Piso: nenhuma regra posterior deixa o resultado menos restrito que este
   * modo. Usado pelo `requiresApproval` da própria tool.
   */
  floor?: boolean;

  /** Condição sobre o contexto (papel, horário, plano...). Vale para mostrar e para executar. */
  when?: (args: { ctx: TCtx; capability: CapabilityInfo }) => boolean | Promise<boolean>;
  /** Condição sobre os dados da chamada (valor, destino...). Só avaliada na hora de executar. */
  whenInput?: (args: { ctx: TCtx; capability: CapabilityInfo; input: unknown }) => boolean | Promise<boolean>;
}

export interface CapabilityInfo {
  name: string;
  kind: CapabilityKind;
  risk: RiskLevel;
  tags: string[];
  entity?: string;
}

export interface PolicyDecision {
  mode: PolicyMode;
  /** Regra que decidiu (id, ou descrição). */
  rule?: string;
  reason?: string;
  /** Alguma regra casou (sem isso, o modo é o padrão `ask`). */
  matched?: boolean;
  /** Decidida por uma regra `final`. */
  final?: boolean;
  /** A regra que decidiu deixa a empresa afrouxar. */
  tenantOverridable?: boolean;
  /** Modo mínimo exigido por regras-piso, e a regra que o exigiu. */
  floor?: PolicyMode;
  floorRule?: string;
}

/**
 * Padrões seguros do toolkit: consultar é livre; criar, editar, executar e
 * mandar mensagem perguntam; excluir pergunta. A aplicação e cada empresa
 * podem afrouxar ou apertar isso com regras próprias.
 */
export const DEFAULT_POLICIES: PolicyRule[] = [
  { id: 'padrao:pergunta', mode: 'ask', tenantOverridable: true, description: 'Por padrão, toda ação pede aprovação (a empresa pode liberar).' },
  { id: 'padrao:leitura-livre', match: { kind: 'read' }, mode: 'auto', description: 'Consultas rodam sozinhas.' },
  {
    id: 'padrao:sensivel',
    match: { kind: ['delete', 'send'] },
    mode: 'ask',
    description: 'Excluir e falar com alguém de fora sempre pedem aprovação, salvo regra da aplicação.',
  },
  { id: 'padrao:alto-risco', match: { risk: 'high' }, mode: 'ask', description: 'Ações de alto risco pedem aprovação, salvo regra da aplicação.' },
];

export function capabilityInfo(tool: DolfinhosTool<any>): CapabilityInfo {
  return {
    name: tool.name,
    kind: tool.kind ?? 'action',
    risk: tool.risk ?? (tool.kind === 'read' ? 'low' : tool.kind === 'delete' ? 'high' : 'medium'),
    tags: tool.tags ?? [],
    ...(tool.entity ? { entity: tool.entity } : {}),
  };
}

/** Regras que a própria tool declara (`requiresApproval`, `canExecute`), entre os padrões e a configuração. */
export function toolRules(tool: DolfinhosTool<any>): PolicyRule[] {
  const rules: PolicyRule[] = [];
  const self = { capability: tool.name };
  // `requiresApproval: true` é um piso: quem escreveu a tool exigiu aprovação, e nenhuma camada afrouxa isso.
  if (tool.requiresApproval === true) {
    rules.push({ id: `tool:${tool.name}:aprovacao`, match: self, mode: 'ask', floor: true });
  } else if (tool.requiresApproval === false) {
    rules.push({ id: `tool:${tool.name}:aprovacao`, match: self, mode: 'auto' });
  } else if (typeof tool.requiresApproval === 'function') {
    const decide = tool.requiresApproval;
    rules.push({ id: `tool:${tool.name}:aprovacao`, match: self, mode: 'auto' });
    rules.push({ id: `tool:${tool.name}:aprovacao-condicional`, match: self, mode: 'ask', floor: true, whenInput: ({ ctx, input }) => decide(input, ctx) });
  }
  if (tool.canExecute) {
    const can = tool.canExecute.bind(tool);
    rules.push({
      id: `tool:${tool.name}:permissao`,
      match: self,
      mode: 'deny',
      final: true,
      reason: 'Sem permissão para esta ação.',
      when: async ({ ctx }) => !(await can(ctx)),
    });
  }
  return rules;
}

const list = <T>(value: OneOrMany<T> | undefined): T[] | undefined => (value === undefined ? undefined : Array.isArray(value) ? value : [value]);

function nameMatches(patterns: string[], name: string) {
  return patterns.some((p) => (p.endsWith('*') ? name.startsWith(p.slice(0, -1)) : p === name));
}

/** Contexto mínimo que as regras sabem ler: `ctx.actor` e `ctx.channel`. */
function facts(ctx: unknown) {
  const c = (ctx ?? {}) as { actor?: Actor; channel?: string };
  return { actor: c.actor, channel: c.channel };
}

export function matches(match: PolicyMatch | undefined, capability: CapabilityInfo, ctx: unknown): boolean {
  if (!match) return true;
  const { actor, channel } = facts(ctx);
  const caps = list(match.capability);
  if (caps && !nameMatches(caps, capability.name)) return false;
  const kinds = list(match.kind);
  if (kinds && !kinds.includes(capability.kind)) return false;
  const risks = list(match.risk);
  if (risks && !risks.includes(capability.risk)) return false;
  const tags = list(match.tag);
  if (tags && !tags.some((t) => capability.tags.includes(t))) return false;
  const entities = list(match.entity);
  if (entities && (!capability.entity || !entities.includes(capability.entity))) return false;
  const channels = list(match.channel);
  if (channels && (!channel || !channels.includes(channel))) return false;
  if (match.actorType && actor?.type !== match.actorType) return false;
  const roles = list(match.role);
  if (roles && !roles.some((r) => actor?.roles?.includes(r))) return false;
  return true;
}

/**
 * Decide o modo de uma capacidade percorrendo as camadas em ordem (padrões,
 * tool, aplicação, empresa). Como no CSS, a última regra que casar vence,
 * a não ser que uma regra `final` case antes: aí ela decide.
 *
 * Sem `input` (decidindo se a tool aparece para o modelo), regras com
 * `whenInput` são ignoradas: elas só valem na hora de executar.
 */
export async function decide<TCtx>(
  layers: ReadonlyArray<ReadonlyArray<PolicyRule<TCtx>>>,
  capability: CapabilityInfo,
  ctx: TCtx,
  input?: { value: unknown },
): Promise<PolicyDecision> {
  let decision: PolicyDecision = { mode: 'ask' };
  let floor: PolicyDecision | undefined;
  for (const layer of layers) {
    for (const rule of layer) {
      if (!matches(rule.match, capability, ctx)) continue;
      if (rule.when && !(await rule.when({ ctx, capability }))) continue;
      if (rule.whenInput) {
        if (!input) continue;
        if (!(await rule.whenInput({ ctx, capability, input: input.value }))) continue;
      }
      const current: PolicyDecision = {
        mode: rule.mode,
        matched: true,
        ...(rule.id || rule.description ? { rule: rule.id ?? rule.description } : {}),
        ...(rule.reason ? { reason: rule.reason } : {}),
        ...(rule.final ? { final: true } : {}),
        ...(rule.tenantOverridable ? { tenantOverridable: true } : {}),
      };
      if (rule.floor && (!floor || RANK[rule.mode] > RANK[floor.mode])) floor = current;
      decision = current;
      if (rule.final) break;
    }
    if (decision.final) break;
  }
  return applyFloor(decision, floor);
}

const RANK: Record<PolicyMode, number> = { auto: 0, ask: 1, deny: 2 };

/** O modo mais restritivo entre dois. */
export const stricter = (a: PolicyMode, b: PolicyMode): PolicyMode => (RANK[a] >= RANK[b] ? a : b);

function applyFloor(decision: PolicyDecision, floor: PolicyDecision | undefined): PolicyDecision {
  if (!floor) return decision;
  const withFloor = { ...decision, floor: floor.mode, ...(floor.rule ? { floorRule: floor.rule } : {}) };
  if (RANK[floor.mode] <= RANK[decision.mode]) return withFloor;
  return { ...withFloor, mode: floor.mode, ...(floor.rule ? { rule: floor.rule } : {}), ...(floor.reason ? { reason: floor.reason } : {}) };
}

/**
 * Decisão final: as camadas da aplicação (incluindo padrões e regras da
 * tool) e, por cima, as regras da empresa. A empresa só restringe, a não ser
 * que a regra da aplicação que decidiu seja `tenantOverridable`; nunca passa
 * de uma regra `final` nem de um piso.
 */
export async function decideWithTenant<TCtx>(
  appLayers: ReadonlyArray<ReadonlyArray<PolicyRule<TCtx>>>,
  tenantRules: ReadonlyArray<PolicyRuleData> | undefined,
  capability: CapabilityInfo,
  ctx: TCtx,
  input?: { value: unknown },
): Promise<PolicyDecision> {
  const base = await decide(appLayers, capability, ctx, input);
  if (!tenantRules?.length || base.final) return base;
  // Regras da empresa são dados: sem funções, sem `final`, sem piso.
  const plain = tenantRules.map(({ id, description, match, mode, reason }) => ({ id, description, match, mode, reason }) as PolicyRule<TCtx>);
  const tenant = await decide([plain], capability, ctx, input);
  if (!tenant.matched) return base;
  const chosen = base.tenantOverridable ? tenant : RANK[tenant.mode] > RANK[base.mode] ? tenant : base;
  return applyFloor(chosen, base.floor ? { mode: base.floor, ...(base.floorRule ? { rule: base.floorRule } : {}) } : undefined);
}

/** `invalid`: a entrada não passa mais no schema. `error`: uma condição da regra falhou. */
export interface PolicyCheck {
  outcome: PolicyMode | 'invalid' | 'error';
  rule?: string;
  reason?: string;
}

/**
 * O que as regras respondem para uma chamada, sem executá-la: a mesma decisão
 * do `runPod`, para fixar em testes. Sem `input`, regras com `whenInput` ficam
 * de fora, e `auto` quer dizer "roda sozinha, a não ser que os dados mudem isso".
 */
export async function checkPolicy<TCtx extends object>(
  tool: DolfinhosTool<TCtx>,
  options: { ctx: TCtx; input?: unknown; policies?: ReadonlyArray<PolicyRule<TCtx>>; tenantPolicies?: ReadonlyArray<PolicyRuleData> },
): Promise<PolicyCheck> {
  const layers = [DEFAULT_POLICIES as PolicyRule<TCtx>[], toolRules(tool) as PolicyRule<TCtx>[], options.policies ?? []];
  const decideNow = (call?: { value: unknown }) => decideWithTenant(layers, options.tenantPolicies, capabilityInfo(tool), options.ctx, call);
  const view = ({ mode, rule, reason }: PolicyDecision): PolicyCheck => ({ outcome: mode, ...(rule ? { rule } : {}), ...(reason ? { reason } : {}) });
  try {
    const visible = await decideNow();
    // Negada sem olhar os dados: o modelo nem vê a ação.
    if (visible.mode === 'deny' || options.input === undefined) return view(visible);
    const parsed = await tool.parameters.safeParseAsync(options.input);
    if (!parsed.success) return { outcome: 'invalid', reason: parsed.error.issues.map((i) => `${i.path.join('.') || '(raiz)'}: ${i.message}`).join('; ') };
    return view(await decideNow({ value: parsed.data }));
  } catch (error) {
    return { outcome: 'error', reason: error instanceof Error ? error.message : String(error) };
  }
}
