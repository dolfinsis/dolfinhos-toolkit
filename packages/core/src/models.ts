import type { LanguageModel } from 'ai';
import { redactSecrets, type CredentialStore } from './credentials.js';
import { patchSettings, type SettingsStore, type TenantModelConfig } from './governance.js';

/** Um provedor de IA que a empresa pode escolher (DeepSeek, Claude, ChatGPT…). */
export interface ModelProviderDef {
  label: string;
  /** Onde criar a chave, o que muda para a empresa… (mostrado na tela). */
  description?: string;
  /** O modelo com a chave da empresa (ou da plataforma). */
  model(apiKey: string, modelId: string): LanguageModel;
  /** Os modelos de texto que a chave enxerga, para a empresa escolher. */
  listModels(apiKey: string): Promise<Array<{ id: string; label?: string }>>;
  /** Testa a chave antes de salvar: `true` ou a mensagem para a pessoa. Padrão: listar os modelos. */
  validate?(apiKey: string): Promise<true | string>;
  /** Modelo sugerido para cada papel (ex.: `{ assistente: 'claude-opus-5-5' }`). */
  defaults?: Partial<Record<string, string>>;
}

export interface ModelRouterConfig {
  providers: Record<string, ModelProviderDef>;
  /** Os papéis que a aplicação usa (ex.: assistente, especialista, bot), na ordem das telas. */
  roles: Record<string, { label: string; description?: string }>;
  /** Chaves das empresas. Sem elas, só a plataforma. */
  credentials?: CredentialStore | null;
  /** Onde fica a escolha de cada empresa (`TenantSettings.ai`). */
  settings?: SettingsStore | null;
  /**
   * A conta de IA da plataforma, para empresas sem chave própria. `null` ou
   * sem `apiKey`: empresa sem chave fica sem IA.
   */
  platform?: { provider: string; apiKey: string | null | undefined; models?: Partial<Record<string, string>> } | null;
  /** Chave das configurações de uma empresa (padrão: o id, ou `_` sem empresa). */
  settingsKey?: (tenantId: string | null) => string;
}

/** Quem paga e quais modelos uma empresa está usando agora. */
export interface ActiveModels {
  provider: string;
  models: Record<string, string>;
  /** `empresa`: chave dela; `plataforma`: conta da aplicação. */
  source: 'empresa' | 'plataforma';
}

export class MissingModelError extends Error {
  constructor(message = 'Esta empresa ainda não configurou a IA. Quem administra cadastra a chave e escolhe o modelo em Central de IA, na aba Modelo de IA.') {
    super(message);
    this.name = 'MissingModelError';
  }
}

export class ModelConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelConfigError';
  }
}

export interface ModelRouter {
  readonly providers: Record<string, ModelProviderDef>;
  readonly roles: ModelRouterConfig['roles'];
  /** O modelo de um papel para a empresa, com a chave certa. Lança `MissingModelError` sem nenhuma. */
  model(tenantId: string | null, role: string): Promise<LanguageModel>;
  /** O que a empresa usa hoje, ou `null` se ela está sem IA. */
  active(tenantId: string | null): Promise<ActiveModels | null>;
  /** Modelos que a chave da empresa enxerga nesse provedor. */
  available(tenantId: string | null, provider: string): Promise<Array<{ id: string; label?: string }>>;
  /** Grava a escolha da empresa (provedor com chave dela e um modelo por papel, todos da lista do provedor). */
  configure(tenantId: string | null, choice: unknown): Promise<TenantModelConfig>;
  /** Volta ao automático (a chave cadastrada com os modelos sugeridos, ou a plataforma). */
  reset(tenantId: string | null): Promise<void>;
}

const has = (o: object, k: string) => Object.hasOwn(o, k);

/**
 * Escolhe provedor, modelo e chave para cada empresa e papel, nesta ordem:
 * 1. o que a empresa configurou (com a chave dela);
 * 2. a chave que ela cadastrou, com os modelos sugeridos do provedor;
 * 3. a conta da plataforma.
 * Sem nenhum, lança `MissingModelError` com a mensagem para a pessoa.
 */
export function createModelRouter(config: ModelRouterConfig): ModelRouter {
  const { providers, roles } = config;
  const settingsKey = config.settingsKey ?? ((tenantId: string | null) => tenantId ?? '_');
  const platform = config.platform && config.platform.apiKey && has(providers, config.platform.provider) ? config.platform : null;
  const roleNames = Object.keys(roles);

  const keyOf = async (tenantId: string | null, provider: string) => (config.credentials ? config.credentials.get(tenantId, provider) : null);
  const defaultsFor = (provider: string) => {
    const defaults = providers[provider]!.defaults ?? {};
    return roleNames.every((r) => defaults[r]) ? (Object.fromEntries(roleNames.map((r) => [r, defaults[r]!])) as Record<string, string>) : null;
  };

  async function resolve(tenantId: string | null): Promise<(ActiveModels & { apiKey: string }) | null> {
    const chosen = config.settings ? (await config.settings.get(settingsKey(tenantId)))?.ai : undefined;
    if (chosen && has(providers, chosen.provider)) {
      const apiKey = await keyOf(tenantId, chosen.provider);
      if (apiKey) {
        const fallback = providers[chosen.provider]!.defaults ?? {};
        const models = Object.fromEntries(roleNames.map((r) => [r, chosen.models[r] ?? fallback[r] ?? ''])) as Record<string, string>;
        if (roleNames.every((r) => models[r])) return { provider: chosen.provider, models, source: 'empresa', apiKey };
      }
    }
    // Sem escolha (ou a chave dela foi removida): a primeira chave cadastrada com modelos sugeridos.
    if (config.credentials) {
      const saved = new Set((await config.credentials.list(tenantId)).map((c) => c.name));
      for (const name of Object.keys(providers)) {
        const models = saved.has(name) ? defaultsFor(name) : null;
        if (!models) continue;
        const apiKey = await keyOf(tenantId, name);
        if (apiKey) return { provider: name, models, source: 'empresa', apiKey };
      }
    }
    if (platform) {
      const defaults = providers[platform.provider]!.defaults ?? {};
      const models = Object.fromEntries(roleNames.map((r) => [r, platform.models?.[r] ?? defaults[r] ?? ''])) as Record<string, string>;
      if (roleNames.every((r) => models[r])) return { provider: platform.provider, models, source: 'plataforma', apiKey: platform.apiKey! };
    }
    return null;
  }

  return {
    providers,
    roles,

    async model(tenantId, role) {
      if (!has(roles, role)) throw new Error(`Dolfinhos: papel de modelo desconhecido: "${role}".`);
      const active = await resolve(tenantId);
      if (!active) throw new MissingModelError();
      return providers[active.provider]!.model(active.apiKey, active.models[role]!);
    },

    async active(tenantId) {
      const found = await resolve(tenantId);
      if (!found) return null;
      const { apiKey: _key, ...rest } = found;
      return rest;
    },

    async available(tenantId, provider) {
      if (!has(providers, provider)) throw new ModelConfigError(`Provedor desconhecido: "${provider}".`);
      const apiKey = await keyOf(tenantId, provider);
      if (!apiKey) throw new ModelConfigError('Cadastre a chave deste provedor para ver os modelos.');
      return providers[provider]!.listModels(apiKey);
    },

    async configure(tenantId, choice) {
      const c = (choice ?? {}) as { provider?: unknown; models?: unknown };
      const provider = typeof c.provider === 'string' ? c.provider : '';
      if (!has(providers, provider)) throw new ModelConfigError(`Provedor desconhecido: "${provider}".`);
      if (!config.settings) throw new ModelConfigError('A aplicação não guarda configurações por empresa.');
      const raw = c.models && typeof c.models === 'object' ? (c.models as Record<string, unknown>) : {};
      let listed: Array<{ id: string }>;
      try {
        listed = await this.available(tenantId, provider);
      } catch (error) {
        if (error instanceof ModelConfigError) throw error;
        // Chave revogada, provedor fora do ar: a pessoa precisa saber o motivo, sem a chave na mensagem.
        throw new ModelConfigError(`Não foi possível conferir os modelos agora: ${redactSecrets(error instanceof Error ? error.message : String(error))}`);
      }
      const list = new Set(listed.map((m) => m.id));
      const models: Record<string, string> = {};
      for (const role of roleNames) {
        const id = typeof raw[role] === 'string' ? (raw[role] as string) : '';
        if (!id) throw new ModelConfigError(`Escolha o modelo de "${roles[role]!.label}".`);
        if (!list.has(id)) throw new ModelConfigError(`O modelo "${id}" não está disponível para esta chave.`);
        models[role] = id;
      }
      const ai: TenantModelConfig = { provider, models };
      await patchSettings(config.settings, settingsKey(tenantId), { ai });
      return ai;
    },

    async reset(tenantId) {
      if (!config.settings) return;
      await patchSettings(config.settings, settingsKey(tenantId), { ai: null });
    },
  };
}
