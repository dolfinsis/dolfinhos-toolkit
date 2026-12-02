import { describe, expect, it, vi } from 'vitest';
import { createInMemoryCredentialStore, createInMemorySettingsStore, createModelRouter, MissingModelError, ModelConfigError, type ModelProviderDef } from '../src/index.js';

/** Provedor falso: o "modelo" devolvido diz qual chave e qual id foram usados. */
const fake = (name: string, models: string[], defaults?: Record<string, string>): ModelProviderDef => ({
  label: name,
  model: (apiKey, modelId) => `${name}:${modelId}@${apiKey}` as never,
  listModels: vi.fn(async () => models.map((id) => ({ id }))),
  ...(defaults ? { defaults } : {}),
});

function setup(platformKey: string | null = 'chave-plataforma') {
  const credentials = createInMemoryCredentialStore();
  const settings = createInMemorySettingsStore();
  const router = createModelRouter({
    providers: {
      deepseek: fake('deepseek', ['deepseek-flash', 'deepseek-v4-pro'], { assistente: 'deepseek-flash', bot: 'deepseek-flash' }),
      anthropic: fake('anthropic', ['claude-opus-5-5', 'claude-sonnet-5-5'], { assistente: 'claude-opus-5-5', bot: 'claude-opus-5-5' }),
      openai: fake('openai', ['gpt-5.5', 'gpt-6-sol']),
    },
    roles: { assistente: { label: 'Assistente' }, bot: { label: 'Bot' } },
    credentials,
    settings,
    platform: { provider: 'deepseek', apiKey: platformKey, models: { bot: 'deepseek-v4-pro' } },
  });
  return { router, credentials, settings };
}

describe('roteador de modelos', () => {
  it('sem nada da empresa, usa a plataforma; sem plataforma, avisa o que fazer', async () => {
    expect(await setup().router.model('t1', 'bot')).toBe('deepseek:deepseek-v4-pro@chave-plataforma');
    expect(await setup().router.active('t1')).toEqual({ provider: 'deepseek', models: { assistente: 'deepseek-flash', bot: 'deepseek-v4-pro' }, source: 'plataforma' });
    const none = setup(null).router;
    await expect(none.model('t1', 'assistente')).rejects.toBeInstanceOf(MissingModelError);
    expect(await none.active('t1')).toBeNull();
    await expect(none.model('t1', 'outro')).rejects.toThrow('papel de modelo desconhecido');
  });

  it('com chave cadastrada e sem escolha, usa a chave dela com os modelos sugeridos', async () => {
    const { router, credentials } = setup();
    await credentials.set('t1', 'anthropic', 'sk-ant-da-empresa');
    expect(await router.model('t1', 'assistente')).toBe('anthropic:claude-opus-5-5@sk-ant-da-empresa');
    // Provedor sem modelos sugeridos (OpenAI) só vale depois que a empresa escolhe.
    await credentials.set('t2', 'openai', 'sk-openai');
    expect((await router.active('t2'))?.source).toBe('plataforma');
  });

  it('a escolha da empresa só aceita provedor com chave dela e modelos da lista; reset volta ao automático', async () => {
    const { router, credentials, settings } = setup();
    await settings.set('t1', { rules: [{ mode: 'deny', match: { kind: 'delete' } }] });
    await expect(router.configure('t1', { provider: 'openai', models: { assistente: 'gpt-5.5', bot: 'gpt-5.5' } })).rejects.toThrow('Cadastre a chave');
    await credentials.set('t1', 'openai', 'sk-openai');
    await expect(router.configure('t1', { provider: 'openai', models: { assistente: 'gpt-5.5' } })).rejects.toThrow('Escolha o modelo de "Bot"');
    await expect(router.configure('t1', { provider: 'openai', models: { assistente: 'gpt-5.5', bot: 'gpt-9' } })).rejects.toBeInstanceOf(ModelConfigError);
    await expect(router.configure('t1', { provider: 'constructor', models: {} })).rejects.toThrow('Provedor desconhecido');

    await router.configure('t1', { provider: 'openai', models: { assistente: 'gpt-6-sol', bot: 'gpt-5.5' } });
    expect(await router.model('t1', 'assistente')).toBe('openai:gpt-6-sol@sk-openai');
    expect(await router.model('t1', 'bot')).toBe('openai:gpt-5.5@sk-openai');
    // As regras da empresa continuam lá.
    expect((await settings.get('t1'))?.rules).toHaveLength(1);

    // Chave removida: a escolha fica sem efeito e volta para a plataforma.
    await credentials.remove('t1', 'openai');
    expect((await router.active('t1'))?.source).toBe('plataforma');

    await router.reset('t1');
    expect((await settings.get('t1'))?.ai).toBeUndefined();
    expect((await settings.get('t1'))?.rules).toHaveLength(1);
  });
});
