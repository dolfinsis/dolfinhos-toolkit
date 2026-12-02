import { describe, expect, it, vi } from 'vitest';
import { anthropicProvider, deepseekProvider, openaiProvider } from '../src/index.js';

/** fetch falso: guarda o pedido e responde com o corpo dado (ou um status de erro). */
function fakeFetch(body: unknown, status = 200) {
  return vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
}

describe('provedores prontos', () => {
  it('Claude: lista modelos com x-api-key e versão da API, e monta o modelo do AI SDK', async () => {
    const fetch = fakeFetch({ data: [{ type: 'model', id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' }, { type: 'model', id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' }], has_more: false });
    const claude = anthropicProvider({ fetch, defaults: { assistente: 'claude-opus-5-5' } });
    expect(await claude.listModels('sk-ant-x')).toEqual([
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
    ]);
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe('https://api.anthropic.com/v1/models?limit=1000');
    expect(init?.headers).toMatchObject({ 'x-api-key': 'sk-ant-x', 'anthropic-version': '2023-06-01' });
    const model = claude.model('sk-ant-x', 'claude-opus-5-5') as { modelId: string; provider: string };
    expect(model.modelId).toBe('claude-opus-5-5');
    expect(model.provider).toContain('anthropic');
    expect(claude.defaults).toEqual({ assistente: 'claude-opus-5-5' });
  });

  it('ChatGPT: só modelos de conversa por texto, pela API de Chat Completions', async () => {
    const fetch = fakeFetch({
      data: ['gpt-6-sol', 'gpt-5.5', 'o4-mini', 'gpt-realtime', 'gpt-image-2', 'text-embedding-3-large', 'whisper-1', 'gpt-4o-mini-tts', 'gpt-5.3-codex', 'dall-e-3', 'o3-pro', 'gpt-5-pro-2025-10-06', 'o4-mini-deep-research'].map((id) => ({ id })),
    });
    const gpt = openaiProvider({ fetch });
    expect((await gpt.listModels('sk-x')).map((m) => m.id)).toEqual(['gpt-5.5', 'gpt-6-sol', 'o4-mini']);
    expect(fetch.mock.calls[0]![1]?.headers).toMatchObject({ authorization: 'Bearer sk-x' });
    const model = gpt.model('sk-x', 'gpt-6-sol') as { modelId: string; provider: string };
    expect(model).toMatchObject({ modelId: 'gpt-6-sol' });
    expect(model.provider).toBe('openai.chat');
  });

  it('teste de chave: recusa clara em 401, aviso de indisponível em outros erros, sem repetir a chave', async () => {
    expect(await deepseekProvider({ fetch: fakeFetch({ data: [{ id: 'deepseek-flash' }] }) }).validate!('sk-boa')).toBe(true);
    const refused = await anthropicProvider({ fetch: fakeFetch({ error: { message: 'invalid x-api-key' } }, 401) }).validate!('sk-ant-ruim-123');
    expect(refused).toBe('O Claude recusou esta chave. Confira se copiou a chave inteira e se ela está ativa na sua conta.');
    expect(await openaiProvider({ fetch: fakeFetch({}, 503) }).validate!('sk-x')).toContain('o ChatGPT respondeu 503');
    const offline = vi.fn(async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    expect(await deepseekProvider({ fetch: offline }).validate!('sk-x')).toContain('Não foi possível falar com o DeepSeek');
  });
});
