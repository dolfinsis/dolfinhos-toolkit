import { createInMemoryAdapter, createInMemoryAuditStore, createInMemorySettingsStore, createOrchestrator, createPod, defineTool } from '@dolfinhos/core';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { scriptedModel } from '../../core/test/helpers.js';
import { createDolfinhos, SettingsValidationError } from '../src/index.js';

const ana = { actor: { type: 'user' as const, id: 'ana', tenantId: 't1', roles: ['AGENT'] }, channel: 'app' };
const bot = { actor: { type: 'service' as const, id: 'bot-vendas', tenantId: 't1' }, channel: 'bot' };

function setup(steps: Parameters<typeof scriptedModel>[0]) {
  const executed = vi.fn();
  const criar = defineTool({
    name: 'criar_contato',
    title: 'Criar contato',
    kind: 'create',
    tags: ['contatos'],
    description: 'Cria um contato',
    parameters: z.object({ nome: z.string() }),
    execute: (input) => {
      executed(input);
      return { id: 'c1' };
    },
  });
  const ver = defineTool({ name: 'ver_contato', kind: 'read', description: 'Vê', parameters: z.object({}), execute: () => ({ nome: 'Zé' }) });
  const model = scriptedModel(steps);
  const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model, systemPrompt: 's', tools: [criar, ver] }] });
  const settings = createInMemorySettingsStore();
  const audit = createInMemoryAuditStore();
  const dolfinhos = createDolfinhos({ pod, memory: createInMemoryAdapter(), settings, audit });
  return { dolfinhos, executed, model, settings };
}

describe('createDolfinhos pelo backend', () => {
  it('chat pausa para aprovação, approve executa, e a auditoria registra quem, onde e o quê', async () => {
    const { dolfinhos, executed } = setup([{ text: 'Vou criar.', toolCalls: [{ name: 'criar_contato', input: { nome: 'Zé' } }] }, { text: 'Criado.' }]);

    const first = await dolfinhos.chat({ ctx: ana, message: 'cadastre o Zé' });
    expect(first).toMatchObject({ status: 'awaiting_approval', text: 'Vou criar.', pendingApproval: { toolName: 'criar_contato', title: 'Criar contato' } });
    expect(executed).not.toHaveBeenCalled();

    const second = await dolfinhos.approve({ ctx: ana, sessionId: first.sessionId, executionId: first.pendingApproval!.executionId, approved: true });
    expect(second).toMatchObject({ status: 'completed', text: 'Criado.', pendingApproval: null, error: null });
    expect(executed).toHaveBeenCalledExactlyOnceWith({ nome: 'Zé' });

    const [record] = await dolfinhos.audit.list({ tenantId: 't1' });
    expect(record).toMatchObject({ capability: 'criar_contato', decision: 'approved', status: 'success', actor: ana.actor, channel: 'app', sessionId: first.sessionId });
    // A sessão é da Ana: outro usuário da mesma empresa não a continua.
    const other = await dolfinhos.chat({ ctx: { ...ana, actor: { ...ana.actor, id: 'bia' } }, sessionId: first.sessionId, message: 'oi' });
    expect(other.error?.code).toBe('session_not_found');
  });

  it('as regras da empresa entram por cima das da aplicação, e as preferências vão para o prompt', async () => {
    const { dolfinhos, executed, model } = setup([{ toolCalls: [{ name: 'criar_contato', input: { nome: 'Zé' } }] }, { text: 'Feito.' }]);
    await dolfinhos.settings.set('t1', {
      rules: [{ match: { capability: 'criar_contato' }, mode: 'auto', description: 'Cadastro livre nesta empresa' }],
      instructions: 'Fale sempre de forma bem curta.',
    });

    const result = await dolfinhos.task({ ctx: ana, instruction: 'cadastre o Zé' });
    expect(result.status).toBe('completed');
    expect(executed).toHaveBeenCalledOnce();
    expect(JSON.stringify(model.doStreamCalls[0]!.prompt[0])).toContain('Fale sempre de forma bem curta.');
    const [record] = await dolfinhos.audit.list({ tenantId: 't1' });
    expect(record).toMatchObject({ decision: 'auto', rule: 'Cadastro livre nesta empresa' });
  });

  it('regra final da aplicação vale mesmo se a empresa liberar', async () => {
    const executed = vi.fn();
    const criar = defineTool({ name: 'criar', kind: 'create', description: 'c', parameters: z.object({}), execute: () => executed() });
    const model = scriptedModel([{ toolCalls: [{ name: 'criar', input: {} }] }, { text: 'Não posso.' }]);
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model, systemPrompt: 's', tools: [criar] }] });
    const settings = createInMemorySettingsStore();
    await settings.set('t1', { rules: [{ mode: 'auto' }] });
    const dolfinhos = createDolfinhos({
      pod,
      memory: createInMemoryAdapter(),
      settings,
      policies: [{ match: { actorType: 'service', kind: ['create', 'update', 'delete'] }, mode: 'deny', final: true, reason: 'Bots só consultam.' }],
    });

    const result = await dolfinhos.chat({ ctx: bot, message: 'cria' });
    expect(model.doStreamCalls[0]!.tools ?? []).toHaveLength(0);
    expect(result.status).toBe('completed');
    expect(executed).not.toHaveBeenCalled();
  });

  it('valida as configurações antes de gravar', async () => {
    const { dolfinhos } = setup([]);
    await expect(dolfinhos.settings.set('t1', { rules: [{ mode: 'talvez' }] })).rejects.toBeInstanceOf(SettingsValidationError);
    await expect(dolfinhos.settings.set('t1', { rules: [{ match: { cor: 'azul' }, mode: 'ask' }] })).rejects.toBeInstanceOf(SettingsValidationError);
    expect(await dolfinhos.settings.get('t1')).toEqual({ rules: [] });
  });

  it('lista as capacidades com tipo, risco e título', () => {
    const { dolfinhos } = setup([]);
    expect(dolfinhos.capabilities()).toEqual([
      { name: 'criar_contato', kind: 'create', risk: 'medium', tags: ['contatos'], title: 'Criar contato', description: 'Cria um contato' },
      { name: 'ver_contato', kind: 'read', risk: 'low', tags: [], description: 'Vê' },
    ]);
  });
});

describe('revisão de segurança (servidor)', () => {
  it('se as regras da empresa não carregam, a execução para em vez de seguir sem elas', async () => {
    const executed = vi.fn();
    const excluir = defineTool({ name: 'excluir', kind: 'update', description: 'x', parameters: z.object({}), execute: () => executed() });
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model: scriptedModel([{ toolCalls: [{ name: 'excluir', input: {} }] }]), systemPrompt: 's', tools: [excluir] }] });
    const settings = { get: vi.fn(async () => { throw new Error('banco fora'); }), set: vi.fn() };
    const dolfinhos = createDolfinhos({ pod, memory: createInMemoryAdapter(), settings, policies: [{ mode: 'auto' }] });
    const result = await dolfinhos.chat({ ctx: ana, message: 'exclui' });
    expect(result).toMatchObject({ status: 'failed', error: { code: 'internal_error' } });
    expect(executed).not.toHaveBeenCalled();
  });

  it('bot e usuário com o mesmo id não dividem conversas', async () => {
    const { dolfinhos } = setup([{ text: 'oi' }, { text: 'oi' }]);
    const user = { actor: { type: 'user' as const, id: '42', tenantId: 't1' }, channel: 'app' };
    const service = { actor: { type: 'service' as const, id: '42', tenantId: 't1' }, channel: 'bot' };
    const mine = await dolfinhos.chat({ ctx: user, message: 'oi' });
    expect((await dolfinhos.history({ ctx: service, sessionId: mine.sessionId })).ok).toBe(false);
    expect((await dolfinhos.history({ ctx: user, sessionId: mine.sessionId })).ok).toBe(true);
  });

  it('aplicação sem empresas: as regras gravadas valem nas execuções', async () => {
    const executed = vi.fn();
    const criar = defineTool({ name: 'criar', kind: 'update', description: 'c', parameters: z.object({}), execute: () => executed() });
    const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model: scriptedModel([{ toolCalls: [{ name: 'criar', input: {} }] }, { text: 'ok' }]), systemPrompt: 's', tools: [criar] }] });
    const dolfinhos = createDolfinhos({ pod, memory: createInMemoryAdapter(), settings: createInMemorySettingsStore(), policies: [{ mode: 'auto' }] });
    const solo = { actor: { type: 'user' as const, id: 'u1' }, userId: 'u1' };
    expect(dolfinhos.tenantOf(solo)).toBeNull();
    await dolfinhos.settings.set(null, { rules: [{ match: { capability: 'criar' }, mode: 'deny', reason: 'não' }] });
    await dolfinhos.chat({ ctx: solo, message: 'cria' });
    expect(executed).not.toHaveBeenCalled();
  });
});

describe('orquestrador pelo servidor', () => {
  it('especialista criado numa requisição continua na seguinte (aprovação no meio)', async () => {
    const executed = vi.fn();
    const excluir = defineTool({ name: 'excluir_item', title: 'Excluir item', kind: 'delete', tags: ['itens'], description: 'Exclui', parameters: z.object({ id: z.string() }), execute: (i) => executed(i) });
    const orchestratorModel = scriptedModel(
      [{ toolCalls: [{ name: 'delegar_tarefa', input: { objetivo: 'Excluir o item 7', capacidades: ['excluir_item'], nome: 'Especialista em itens' } }] }, { text: 'Excluído.' }],
      'orq',
    );
    const workerModel = scriptedModel([{ toolCalls: [{ name: 'excluir_item', input: { id: '7' } }] }, { toolCalls: [{ name: 'concluir_tarefa', input: { resumo: 'Item 7 excluído.' } }] }], 'worker');
    const pod = createOrchestrator({ name: 'p', capabilities: [excluir], model: orchestratorModel, workerModel });
    const dolfinhos = createDolfinhos({ pod, memory: createInMemoryAdapter() });

    const first = await dolfinhos.chat({ ctx: ana, message: 'exclua o item 7' });
    expect(first).toMatchObject({ status: 'awaiting_approval', pendingApproval: { toolName: 'excluir_item', title: 'Excluir item' } });
    const history = await dolfinhos.history({ ctx: ana, sessionId: first.sessionId });
    expect(history.ok && history.snapshot.activeAgent).toEqual({ id: 'especialista-1', name: 'Especialista em itens' });

    const second = await dolfinhos.approve({ ctx: ana, sessionId: first.sessionId, executionId: first.pendingApproval!.executionId, approved: true });
    expect(executed).toHaveBeenCalledExactlyOnceWith({ id: '7' });
    expect(second).toMatchObject({ status: 'completed', text: 'Excluído.' });
  });
});

describe('capacidades de um pod com orquestrador', () => {
  it('lista as ações do catálogo (inclusive escrita) e esconde as ferramentas internas', () => {
    const t = (name: string, kind: 'read' | 'create') => defineTool({ name, kind, description: name, parameters: z.object({}), execute: () => 1 });
    const pod = createOrchestrator({ name: 'p', capabilities: [t('ver', 'read'), t('criar', 'create')], model: scriptedModel([]) });
    const dolfinhos = createDolfinhos({ pod, memory: createInMemoryAdapter() });
    expect(dolfinhos.capabilities().map((c) => c.name).sort()).toEqual(['criar', 'ver']);
  });
});
