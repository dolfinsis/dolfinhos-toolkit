import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { capabilityInfo, checkPolicy, createPod, decide, decideWithTenant, DEFAULT_POLICIES, defineTool, toolRules, type AuditEntry, type PolicyRule } from '../src/index.js';
import { collect, scriptedModel } from './helpers.js';

const user = (roles: string[] = ['AGENT']) => ({ actor: { type: 'user' as const, id: 'u1', tenantId: 't1', roles }, channel: 'app' });
const tool = (meta: Partial<Parameters<typeof defineTool>[0]> = {}) =>
  defineTool({ name: 'mover_negocio', description: 'Move', parameters: z.object({ valor: z.number() }), execute: () => 'ok', ...meta });

async function modeOf(t: ReturnType<typeof tool>, layers: PolicyRule[][], ctx: unknown, input?: unknown) {
  return (await decide([DEFAULT_POLICIES, toolRules(t), ...layers], capabilityInfo(t), ctx, input === undefined ? undefined : { value: input })).mode;
}

describe('decide', () => {
  it('padrões: leitura livre, o resto pergunta', async () => {
    expect(await modeOf(tool({ kind: 'read' }), [], user())).toBe('auto');
    expect(await modeOf(tool({ kind: 'create' }), [], user())).toBe('ask');
    expect(await modeOf(tool(), [], user())).toBe('ask'); // sem tipo = ação desconhecida
    expect(await modeOf(tool({ kind: 'delete' }), [], user())).toBe('ask');
  });

  it('a última regra que casa vence: aplicação libera, empresa volta a pedir', async () => {
    const app: PolicyRule[] = [{ match: { capability: 'mover_*' }, mode: 'auto' }];
    const tenant: PolicyRule[] = [{ match: { kind: 'update' }, mode: 'ask' }];
    const t = tool({ kind: 'update' });
    expect(await modeOf(t, [app], user())).toBe('auto');
    expect(await modeOf(t, [app, tenant], user())).toBe('ask');
  });

  it('regra final não pode ser afrouxada por camadas seguintes', async () => {
    const app: PolicyRule[] = [{ match: { channel: 'bot', kind: ['update', 'delete'] }, mode: 'deny', final: true }];
    const tenant: PolicyRule[] = [{ mode: 'auto' }];
    const t = tool({ kind: 'update' });
    expect(await modeOf(t, [app, tenant], { ...user(), channel: 'bot' })).toBe('deny');
    expect(await modeOf(t, [app, tenant], user())).toBe('auto');
  });

  it('canExecute é final: a empresa não libera o que a aplicação negou por permissão', async () => {
    const t = tool({ kind: 'update', canExecute: (ctx: { actor?: { roles?: string[] } }) => Boolean(ctx.actor?.roles?.includes('ADMIN')) });
    const tenant: PolicyRule[] = [{ mode: 'auto' }];
    expect(await modeOf(t, [tenant], user(['AGENT']))).toBe('deny');
    expect(await modeOf(t, [tenant], user(['ADMIN']))).toBe('auto');
  });

  it('whenInput decide pela chamada e é ignorada ao decidir se a tool aparece', async () => {
    const app: PolicyRule[] = [
      { match: { capability: 'mover_negocio' }, mode: 'auto' },
      { match: { capability: 'mover_negocio' }, mode: 'ask', whenInput: ({ input }) => (input as { valor: number }).valor > 10_000 },
    ];
    const t = tool({ kind: 'update' });
    expect(await modeOf(t, [app], user())).toBe('auto'); // exposição
    expect(await modeOf(t, [app], user(), { valor: 500 })).toBe('auto');
    expect(await modeOf(t, [app], user(), { valor: 50_000 })).toBe('ask');
  });

  it('casa por papel e tipo de ator', async () => {
    const app: PolicyRule[] = [
      { match: { kind: 'delete', role: 'AGENT' }, mode: 'deny' },
      { match: { actorType: 'service' }, mode: 'deny', reason: 'serviços só consultam' },
    ];
    const del = tool({ kind: 'delete' });
    expect(await modeOf(del, [app], user(['AGENT']))).toBe('deny');
    expect(await modeOf(del, [app], user(['ADMIN']))).toBe('ask');
    expect(await modeOf(tool({ kind: 'create' }), [app], { actor: { type: 'service', id: 'bot' }, channel: 'bot' })).toBe('deny');
  });
});

describe('runPod com políticas', () => {
  it('esconde o que é negado, nega pela chamada, audita cada decisão e injeta preferências', async () => {
    const mover = defineTool({
      name: 'mover',
      kind: 'update',
      description: 'm',
      parameters: z.object({ valor: z.number() }),
      execute: ({ valor }) => ({ movido: valor }),
    });
    const excluir = defineTool({ name: 'excluir', kind: 'delete', description: 'x', parameters: z.object({}), execute: () => 'x' });
    const model = scriptedModel([
      { toolCalls: [{ name: 'mover', input: { valor: 100 } }] },
      { toolCalls: [{ name: 'mover', input: { valor: 99_999 } }] },
      { text: 'Feito.' },
    ]);
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model, systemPrompt: 's', tools: [mover, excluir] }] });
    const audits: AuditEntry[] = [];
    const policies: PolicyRule[][] = [
      [
        { match: { capability: 'mover' }, mode: 'auto' },
        { match: { capability: 'mover' }, mode: 'deny', reason: 'Acima do limite.', whenInput: ({ input }) => (input as { valor: number }).valor > 10_000 },
        { match: { kind: 'delete', role: 'AGENT' }, mode: 'deny' },
      ],
    ];

    const { events, result } = await collect({
      pod,
      ctx: user(['AGENT']),
      message: 'move',
      policies,
      instructions: 'Sempre trate o cliente por "você".',
      onAudit: (e) => void audits.push(e),
    });

    expect(model.doStreamCalls[0]!.tools!.map((t) => t.name)).toEqual(['mover']); // excluir escondido
    expect(JSON.stringify(model.doStreamCalls[0]!.prompt[0])).toContain('Sempre trate o cliente');
    const results = events.filter((e) => e.type === 'tool.result');
    expect(results[0]).toMatchObject({ status: 'success', output: { movido: 100 } });
    expect(results[1]).toMatchObject({ status: 'error', output: { denied: true, reason: 'Acima do limite.' } });
    expect(audits.map((a) => [a.capability, a.decision, a.status])).toEqual([
      ['mover', 'auto', 'success'],
      ['mover', 'denied', 'denied'],
    ]);
    expect(result.status).toBe('completed');
  });

  it('audita aprovação e recusa do usuário', async () => {
    const criar = defineTool({ name: 'criar', kind: 'create', description: 'c', parameters: z.object({}), execute: () => 'ok' });
    const model = scriptedModel([
      { toolCalls: [{ name: 'criar', input: {} }] },
      { text: 'ok' },
      { toolCalls: [{ name: 'criar', input: {} }] },
      { text: 'ok' },
    ]);
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model, systemPrompt: 's', tools: [criar] }] });
    const audits: AuditEntry[] = [];
    const onAudit = (e: AuditEntry) => void audits.push(e);

    const first = await collect({ pod, ctx: user(), message: 'cria', onAudit });
    const second = await collect({ pod, ctx: user(), ...first.result, approval: { executionId: first.result.pending!.executionId, approved: true }, onAudit });
    const third = await collect({ pod, ctx: user(), ...second.result, message: 'cria outro', onAudit });
    await collect({ pod, ctx: user(), ...third.result, approval: { executionId: third.result.pending!.executionId, approved: false }, onAudit });
    expect(audits.map((a) => [a.decision, a.status])).toEqual([
      ['approved', 'success'],
      ['rejected', 'rejected'],
    ]);
  });
});

describe('seletores de capacidades', () => {
  it('monta as tools do agente a partir do catálogo', async () => {
    const t = (name: string, kind: 'read' | 'create' | 'delete', tags: string[]) =>
      defineTool({ name, kind, tags, description: name, parameters: z.object({}), execute: () => name });
    const catalog = [t('ver_pipe', 'read', ['pipes']), t('criar_pipe', 'create', ['pipes']), t('ver_contato', 'read', ['contacts']), t('excluir_pipe', 'delete', ['pipes'])];
    const pod = createPod({
      name: 'p',
      entryAgentId: 'leitor',
      capabilities: catalog,
      agents: [
        { id: 'leitor', name: 'L', model: scriptedModel([]), systemPrompt: 's', capabilities: { kinds: ['read'] } },
        { id: 'funil', name: 'F', model: scriptedModel([]), systemPrompt: 's', capabilities: [{ kinds: ['read'] }, { tags: ['pipes'], exclude: ['excluir_*'] }] },
      ],
    });
    expect(pod.agents.get('leitor')!.tools!.map((x) => x.name)).toEqual(['ver_pipe', 'ver_contato']);
    expect(pod.agents.get('funil')!.tools!.map((x) => x.name)).toEqual(['ver_pipe', 'criar_pipe', 'ver_contato']);
  });
});

describe('revisão de segurança: empresa só restringe, piso da tool', () => {
  const layersFor = (t: ReturnType<typeof tool>, app: PolicyRule[] = []) => [DEFAULT_POLICIES, toolRules(t), app];
  const withTenant = async (t: ReturnType<typeof tool>, app: PolicyRule[], tenant: PolicyRule[], input?: unknown) =>
    (await decideWithTenant(layersFor(t, app), tenant, capabilityInfo(t), user(), input === undefined ? undefined : { value: input })).mode;

  it('requiresApproval é piso: nem a aplicação nem a empresa liberam', async () => {
    const t = tool({ kind: 'action', requiresApproval: true });
    expect(await withTenant(t, [{ match: { kind: 'action' }, mode: 'auto' }], [])).toBe('ask');
    expect(await withTenant(t, [], [{ mode: 'auto' }])).toBe('ask');
    const conditional = tool({ kind: 'action', requiresApproval: (input: unknown) => (input as { valor: number }).valor > 1000 });
    expect(await withTenant(conditional, [{ mode: 'auto' }], [{ mode: 'auto' }], { valor: 5000 })).toBe('ask');
    expect(await withTenant(conditional, [], [], { valor: 10 })).toBe('auto');
  });

  it('a empresa libera o que o padrão deixa ajustável, mas não exclusão nem envio', async () => {
    expect(await withTenant(tool({ kind: 'update' }), [], [{ mode: 'auto' }])).toBe('auto');
    expect(await withTenant(tool({ kind: 'delete' }), [], [{ mode: 'auto' }])).toBe('ask');
    expect(await withTenant(tool({ kind: 'send' }), [], [{ mode: 'auto' }])).toBe('ask');
    expect(await withTenant(tool({ kind: 'create', risk: 'high' }), [], [{ mode: 'auto' }])).toBe('ask');
  });

  it('a empresa não desfaz uma negação da aplicação, mesmo sem final; mas restringe à vontade', async () => {
    const app: PolicyRule[] = [{ match: { channel: 'app' }, mode: 'deny' }];
    expect(await withTenant(tool({ kind: 'update' }), app, [{ mode: 'auto' }])).toBe('deny');
    expect(await withTenant(tool({ kind: 'read' }), [], [{ match: { kind: 'read' }, mode: 'deny' }])).toBe('deny');
  });

  it('a aplicação pode deixar uma decisão nas mãos da empresa com tenantOverridable', async () => {
    const app: PolicyRule[] = [{ match: { kind: 'delete' }, mode: 'ask', tenantOverridable: true }];
    expect(await withTenant(tool({ kind: 'delete' }), app, [{ match: { kind: 'delete' }, mode: 'auto' }])).toBe('auto');
  });

  it('permissão revogada entre a pausa e a aprovação: não executa e fica na auditoria', async () => {
    const executed: unknown[] = [];
    const criar = defineTool({ name: 'criar', kind: 'create', description: 'c', parameters: z.object({}), execute: () => void executed.push(1) });
    const model = scriptedModel([{ toolCalls: [{ name: 'criar', input: {} }] }, { text: 'Não deu.' }]);
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model, systemPrompt: 's', tools: [criar] }] });
    const audits: AuditEntry[] = [];
    const first = await collect({ pod, ctx: user(), message: 'cria', onAudit: (e) => void audits.push(e) });
    const second = await collect({
      pod,
      ctx: user(),
      ...first.result,
      approval: { executionId: first.result.pending!.executionId, approved: true },
      tenantPolicies: [{ id: 'empresa:bloqueio', match: { capability: 'criar' }, mode: 'deny', reason: 'Bloqueado pela empresa.' }],
      onAudit: (e) => void audits.push(e),
    });
    expect(executed).toEqual([]);
    expect(second.events.find((e) => e.type === 'tool.result')).toMatchObject({ output: { denied: true, reason: 'Bloqueado pela empresa.' } });
    expect(audits.map((a) => [a.decision, a.rule])).toEqual([['denied', 'empresa:bloqueio']]);
  });
});

describe('checkPolicy', () => {
  it('responde como a execução: dados, papel, empresa, schema e condição que falha', async () => {
    const t = tool({ kind: 'update' });
    const policies: PolicyRule<any>[] = [
      { id: 'livre', match: { kind: 'update' }, mode: 'auto' },
      { id: 'alto', whenInput: ({ input }) => (input as { valor: number }).valor > 10, mode: 'ask' },
      { id: 'visitante', match: { role: 'VISITANTE' }, mode: 'deny', reason: 'Só leitura.' },
    ];
    const check = (ctx: any, input?: unknown, extra = {}) => checkPolicy(t, { ctx, policies, ...(input === undefined ? {} : { input }), ...extra });
    expect(await check(user())).toEqual({ outcome: 'auto', rule: 'livre' });
    expect(await check(user(), { valor: 5 })).toMatchObject({ outcome: 'auto' });
    expect(await check(user(), { valor: 50 })).toEqual({ outcome: 'ask', rule: 'alto' });
    expect(await check(user(), { valor: 'x' })).toMatchObject({ outcome: 'invalid', reason: expect.stringContaining('valor') });
    // Negada antes de olhar os dados, como na execução.
    expect(await check(user(['VISITANTE']), { valor: 'x' })).toEqual({ outcome: 'deny', rule: 'visitante', reason: 'Só leitura.' });
    expect(await check(user(), undefined, { tenantPolicies: [{ mode: 'deny' }] })).toMatchObject({ outcome: 'deny' });
    const broken = tool({ canExecute: () => { throw new Error('banco fora'); } });
    expect(await checkPolicy(broken, { ctx: user() })).toEqual({ outcome: 'error', reason: 'banco fora' });
  });
});
