import { createAnthropic } from '@ai-sdk/anthropic';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenAI } from '@ai-sdk/openai';
import type { ModelProviderDef } from '@dolfinhos/core';

export interface ProviderOptions {
  /** Modelo sugerido para cada papel da aplicação (ex.: `{ assistente: 'claude-opus-5-5' }`). */
  defaults?: Partial<Record<string, string>>;
  label?: string;
  description?: string;
  /** Endereço da API (proxy, região…), no mesmo formato do provedor do AI SDK. */
  baseURL?: string;
  /** `fetch` usado para listar modelos e testar a chave (testes, proxy). */
  fetch?: typeof fetch;
}

/** Resposta de erro de um provedor ao listar modelos (a mensagem nunca leva a chave). */
export class ProviderHttpError extends Error {
  constructor(
    readonly provider: string,
    readonly status: number,
  ) {
    super(`${provider} respondeu ${status}.`);
    this.name = 'ProviderHttpError';
  }
}

type Listed = Array<{ id: string; label?: string }>;

/** Lista modelos num endpoint `/models` e transforma erros em mensagens sem a chave. */
async function listFrom(label: string, url: string, headers: Record<string, string>, doFetch: typeof fetch, pick: (data: any) => Listed): Promise<Listed> {
  const res = await doFetch(url, { headers, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new ProviderHttpError(label, res.status);
  const models = pick(await res.json());
  return models.sort((a, b) => a.id.localeCompare(b.id));
}

/** Testa a chave listando os modelos, que não gasta tokens. */
function validator(label: string, list: (apiKey: string) => Promise<Listed>) {
  return async (apiKey: string): Promise<true | string> => {
    try {
      await list(apiKey);
      return true;
    } catch (error) {
      if (error instanceof ProviderHttpError && (error.status === 401 || error.status === 403)) {
        return `O ${label} recusou esta chave. Confira se copiou a chave inteira e se ela está ativa na sua conta.`;
      }
      if (error instanceof ProviderHttpError) return `Não foi possível testar a chave agora (o ${label} respondeu ${error.status}). Tente de novo em alguns minutos.`;
      return `Não foi possível falar com o ${label} para testar a chave. Tente de novo em alguns minutos.`;
    }
  };
}

/** DeepSeek (API compatível com a da OpenAI). */
export function deepseekProvider(options: ProviderOptions = {}): ModelProviderDef {
  const label = options.label ?? 'DeepSeek';
  const baseURL = options.baseURL ?? 'https://api.deepseek.com';
  const doFetch = options.fetch ?? fetch;
  const listModels = (apiKey: string) =>
    listFrom(label, `${baseURL}/models`, { authorization: `Bearer ${apiKey}` }, doFetch, (data) =>
      (data?.data ?? []).filter((m: { id?: unknown }) => typeof m.id === 'string').map((m: { id: string }) => ({ id: m.id })),
    );
  return {
    label,
    description: options.description ?? 'Crie a chave em platform.deepseek.com, em API keys.',
    model: (apiKey, modelId) => createDeepSeek({ apiKey, baseURL })(modelId),
    listModels,
    validate: validator(label, listModels),
    ...(options.defaults ? { defaults: options.defaults } : {}),
  };
}

/** Claude (Anthropic). O AI SDK já ajusta cada modelo: tira a temperatura onde ela não é aceita e usa o limite de saída do modelo. */
export function anthropicProvider(options: ProviderOptions = {}): ModelProviderDef {
  const label = options.label ?? 'Claude';
  const baseURL = options.baseURL ?? 'https://api.anthropic.com/v1';
  const doFetch = options.fetch ?? fetch;
  const listModels = (apiKey: string) =>
    listFrom(label, `${baseURL}/models?limit=1000`, { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, doFetch, (data) =>
      (data?.data ?? [])
        .filter((m: { id?: unknown; type?: unknown }) => typeof m.id === 'string' && (m.type === undefined || m.type === 'model'))
        .map((m: { id: string; display_name?: string }) => ({ id: m.id, ...(m.display_name ? { label: m.display_name } : {}) })),
    );
  return {
    label,
    description: options.description ?? 'Crie a chave em platform.claude.com, em API keys.',
    model: (apiKey, modelId) => createAnthropic({ apiKey, ...(options.baseURL ? { baseURL: options.baseURL } : {}) })(modelId),
    listModels,
    validate: validator(label, listModels),
    ...(options.defaults ? { defaults: options.defaults } : {}),
  };
}

/** Modelos da OpenAI que não são de conversa por texto (voz, imagem, busca, embeddings…). */
/** Também os que só funcionam na API de Responses (`-pro`, deep research), que a de Chat Completions recusa. */
const OPENAI_NOT_CHAT = /(audio|realtime|transcribe|tts|image|search|embedding|whisper|dall-e|moderation|instruct|codex|live|translate|deep-research|-pro\b)/;

/** ChatGPT (OpenAI), pela API de Chat Completions: sem guardar conversas no servidor da OpenAI. */
export function openaiProvider(options: ProviderOptions = {}): ModelProviderDef {
  const label = options.label ?? 'ChatGPT';
  const baseURL = options.baseURL ?? 'https://api.openai.com/v1';
  const doFetch = options.fetch ?? fetch;
  const listModels = (apiKey: string) =>
    listFrom(label, `${baseURL}/models`, { authorization: `Bearer ${apiKey}` }, doFetch, (data) =>
      (data?.data ?? [])
        .filter((m: { id?: unknown }) => typeof m.id === 'string' && /^(gpt-|o\d)/.test(m.id) && !OPENAI_NOT_CHAT.test(m.id))
        .map((m: { id: string }) => ({ id: m.id })),
    );
  return {
    label,
    description: options.description ?? 'Crie a chave em platform.openai.com, em API keys.',
    model: (apiKey, modelId) => createOpenAI({ apiKey, ...(options.baseURL ? { baseURL: options.baseURL } : {}) }).chat(modelId),
    listModels,
    validate: validator(label, listModels),
    ...(options.defaults ? { defaults: options.defaults } : {}),
  };
}
