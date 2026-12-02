import {
  createInMemoryAdapter,
  createInMemoryAuditStore,
  createInMemoryCredentialStore,
  createInMemorySettingsStore,
  createModelRouter,
  createPod,
  type ModelProviderDef,
} from '@dolfinhos/core';
import { describe, expect, it } from 'vitest';
import { scriptedModel } from '../../core/test/helpers.js';
import { createDolfinhos, CredentialValidationError } from '../src/index.js';

const provider = (label: string, models: string[]): ModelProviderDef => ({
  label,
  model: () => scriptedModel([{ text: 'oi' }]),
  // A chave "boa" lista os modelos; qualquer outra é recusada pelo provedor.
  listModels: async (key) => {
    if (!key.endsWith('boa')) throw new Error('401 Unauthorized: invalid x-api-key sk-ant-vazada-123456');
    return models.map((id) => ({ id }));
  },
});

function setup() {
  const credentials = createInMemoryCredentialStore();
  const settings = createInMemorySettingsStore();
  const audit = createInMemoryAuditStore();
  const models = createModelRouter({
    providers: { anthropic: provider('Claude', ['claude-opus-5-5', 'claude-sonnet-5-5']), openai: provider('ChatGPT', ['gpt-6-sol']) },
    roles: { assistente: { label: 'Assistente' }, bot: { label: 'Bot de atendimento' } },
    credentials,
    settings,
  });
  const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model: scriptedModel([]), systemPrompt: 's' }] });
  const dolfinhos = createDolfinhos({ pod, memory: createInMemoryAdapter(), settings, audit, models, credentials: { store: credentials } });
  return { dolfinhos, settings, audit };
}

describe('provedores e modelos por empresa', () => {
  it('as chaves aceitam os provedores do roteador e testam listando os modelos, sem repetir a chave no erro', async () => {
    const { dolfinhos } = setup();
    expect((await dolfinhos.credentials.list('t1')).map((p) => [p.name, p.label, p.configured])).toEqual([
      ['anthropic', 'Claude', false],
      ['openai', 'ChatGPT', false],
    ]);
    const error = await dolfinhos.credentials.set('t1', 'anthropic', 'sk-ant-ruim').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CredentialValidationError);
    expect((error as Error).message).not.toContain('sk-ant-vazada');
    await dolfinhos.credentials.set('t1', 'anthropic', 'sk-ant-boa');
    expect((await dolfinhos.credentials.list('t1'))[0]!.configured).toBe(true);
  });

  it('escolhe provedor e modelos da lista; salvar as regras não apaga a escolha; tudo vai para a auditoria', async () => {
    const { dolfinhos, settings, audit } = setup();
    await dolfinhos.credentials.set('t1', 'anthropic', 'sk-ant-boa');
    expect(await dolfinhos.models.available('t1', 'anthropic')).toEqual([{ id: 'claude-opus-5-5' }, { id: 'claude-sonnet-5-5' }]);
    await expect(dolfinhos.models.available('t1', 'openai')).rejects.toThrow('Cadastre a chave');

    await dolfinhos.models.configure('t1', { provider: 'anthropic', models: { assistente: 'claude-opus-5-5', bot: 'claude-sonnet-5-5' } }, { type: 'user', id: 'ana' });
    await dolfinhos.settings.set('t1', { rules: [], instructions: 'Seja breve.' });
    expect((await settings.get('t1'))?.ai).toEqual({ provider: 'anthropic', models: { assistente: 'claude-opus-5-5', bot: 'claude-sonnet-5-5' } });

    const described = await dolfinhos.models.describe('t1');
    expect(described.active).toEqual({ provider: 'anthropic', models: { assistente: 'claude-opus-5-5', bot: 'claude-sonnet-5-5' }, source: 'empresa' });
    expect(described.roles.map((r) => r.name)).toEqual(['assistente', 'bot']);

    await dolfinhos.models.reset('t1', { type: 'user', id: 'bia' });
    expect((await settings.get('t1'))?.ai).toBeUndefined();
    expect((await audit.list({ tenantId: 't1' })).map((r) => [r.capability, r.kind, r.actor?.id])).toEqual([
      ['modelos_de_ia', 'delete', 'bia'],
      ['modelos_de_ia', 'update', 'ana'],
      ['chave_de_api_anthropic', 'update', undefined],
    ]);
  });
});
