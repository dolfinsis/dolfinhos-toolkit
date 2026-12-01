import { createInMemoryAdapter, createPod, defineTool } from '@dolfinhos/core';
import { createDolfinhosHandler, toFetchHandler } from '@dolfinhos/server';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { scriptedModel } from '../../core/test/helpers.js';
import { DolfinhosProvider, useDolfinhos, type DolfinhosProviderProps } from '../src/index.js';

function backend(steps: Parameters<typeof scriptedModel>[0]) {
  const execute = vi.fn(async ({ id }: { id: string }) => ({ moved: id }));
  const mover = defineTool({
    name: 'mover_negocio',
    description: 'Move o negócio de fase',
    parameters: z.object({ id: z.string() }),
    requiresApproval: true,
    execute,
  });
  const pod = createPod({
    name: 'crm',
    entryAgentId: 'vendas',
    agents: [{ id: 'vendas', name: 'Vendas', model: scriptedModel(steps), systemPrompt: 's', tools: [mover] }],
  });
  const handler = toFetchHandler(createDolfinhosHandler({ pod, memory: createInMemoryAdapter() }), {
    getContext: (req) => (req.headers.get('authorization') === 'Bearer ok' ? { tenantId: 't', userId: 'u' } : null),
  });
  const fetchSpy = vi.fn((url: RequestInfo | URL, init?: RequestInit) => handler(new Request(String(url), init)));
  return { execute, fetch: fetchSpy as unknown as typeof fetch, fetchSpy };
}

function wrapper(props: Omit<DolfinhosProviderProps, 'children'>) {
  return ({ children }: { children: ReactNode }) => <DolfinhosProvider {...props}>{children}</DolfinhosProvider>;
}

describe('DolfinhosProvider', () => {
  it('envia mensagem com o contexto da tela e mostra a resposta', async () => {
    const api = backend([{ text: 'Negócio 42 está em Proposta.' }]);
    const onSessionIdChange = vi.fn();
    const { result } = renderHook(() => useDolfinhos(), {
      wrapper: wrapper({
        endpoint: 'http://crm.test/dolfinhos',
        context: { screen: 'deal', dealId: 42 },
        headers: async () => ({ authorization: 'Bearer ok' }),
        fetch: api.fetch,
        onSessionIdChange,
      }),
    });

    await act(() => result.current.sendMessage('como está esse negócio?'));

    expect(result.current.status).toBe('idle');
    expect(result.current.messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'como está esse negócio?'],
      ['assistant', 'Negócio 42 está em Proposta.'],
    ]);
    expect(result.current.activeAgent).toEqual({ id: 'vendas', name: 'Vendas' });
    expect(onSessionIdChange).toHaveBeenCalledWith(result.current.sessionId);
    const body = JSON.parse(api.fetchSpy.mock.calls[0]![1]!.body as string);
    expect(body).toEqual({ message: 'como está esse negócio?', context: { screen: 'deal', dealId: 42 } });
  });

  it('pede aprovação e executa só depois do approveAction', async () => {
    const api = backend([{ toolCalls: [{ name: 'mover_negocio', input: { id: '42' } }] }, { text: 'Movido.' }]);
    const { result } = renderHook(() => useDolfinhos(), {
      wrapper: wrapper({ endpoint: 'http://crm.test/dolfinhos', headers: { authorization: 'Bearer ok' }, fetch: api.fetch }),
    });

    await act(() => result.current.sendMessage('move pra fechamento'));
    expect(result.current.status).toBe('awaiting_approval');
    expect(result.current.pendingApproval).toMatchObject({ toolName: 'mover_negocio', args: { id: '42' } });
    expect(api.execute).not.toHaveBeenCalled();

    await act(() => result.current.approveAction());
    expect(api.execute).toHaveBeenCalledOnce();
    expect(result.current.pendingApproval).toBeNull();
    expect(result.current.status).toBe('idle');
    expect(result.current.messages.flatMap((m) => m.tools.map((t) => t.status))).toEqual(['success']);
    expect(result.current.messages.at(-1)?.text).toBe('Movido.');
  });

  it('retoma uma sessão existente pelo sessionId', async () => {
    const api = backend([{ toolCalls: [{ name: 'mover_negocio', input: { id: '7' } }] }]);
    const first = renderHook(() => useDolfinhos(), {
      wrapper: wrapper({ endpoint: 'http://crm.test/dolfinhos', headers: { authorization: 'Bearer ok' }, fetch: api.fetch }),
    });
    await act(() => first.result.current.sendMessage('move o 7'));
    const sessionId = first.result.current.sessionId!;
    first.unmount();

    const { result } = renderHook(() => useDolfinhos(), {
      wrapper: wrapper({ endpoint: 'http://crm.test/dolfinhos', headers: { authorization: 'Bearer ok' }, fetch: api.fetch, sessionId }),
    });
    await waitFor(() => expect(result.current.isLoadingHistory).toBe(false));
    await waitFor(() => expect(result.current.messages).toHaveLength(2));
    expect(result.current.status).toBe('awaiting_approval');
    expect(result.current.pendingApproval).toMatchObject({ args: { id: '7' }, description: 'Move o negócio de fase' });
  });

  it('mostra o erro do servidor', async () => {
    const api = backend([]);
    const { result } = renderHook(() => useDolfinhos(), {
      wrapper: wrapper({ endpoint: 'http://crm.test/dolfinhos', fetch: api.fetch }),
    });
    await act(() => result.current.sendMessage('oi'));
    expect(result.current.status).toBe('error');
    expect(result.current.error).toEqual({ code: 'unauthorized', message: 'Não autenticado.' });
  });
});

describe('DolfinhosProvider (regressões)', () => {
  it('dois envios no mesmo tick geram um POST só', async () => {
    const api = backend([{ text: 'uma vez' }, { text: 'duas vezes' }])
    const { result } = renderHook(() => useDolfinhos(), {
      wrapper: wrapper({ endpoint: 'http://crm.test/dolfinhos', headers: { authorization: 'Bearer ok' }, fetch: api.fetch }),
    })
    await act(() => Promise.all([result.current.sendMessage('a'), result.current.sendMessage('b')]))
    expect(api.fetchSpy).toHaveBeenCalledOnce()
    expect(result.current.messages.map((m) => m.text)).toEqual(['a', 'uma vez'])
  })

  it('trocar de sessão corta a resposta da conversa anterior', async () => {
    const api = backend([{ text: 'resposta A' }, { text: 'resposta B' }])
    // Primeira conversa, para ter uma sessão salva.
    const seed = renderHook(() => useDolfinhos(), {
      wrapper: wrapper({ endpoint: 'http://crm.test/dolfinhos', headers: { authorization: 'Bearer ok' }, fetch: api.fetch }),
    })
    await act(() => seed.result.current.sendMessage('primeira'))
    const savedId = seed.result.current.sessionId!
    seed.unmount()

    // Um fetch que segura a resposta do POST até liberarmos.
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const slowFetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') await gate
      return api.fetch(url, init)
    }) as typeof fetch

    let sessionId: string | null = null
    const { result, rerender } = renderHook(() => useDolfinhos(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <DolfinhosProvider endpoint="http://crm.test/dolfinhos" headers={{ authorization: 'Bearer ok' }} fetch={slowFetch} sessionId={sessionId}>
          {children}
        </DolfinhosProvider>
      ),
    })
    let pending!: Promise<void>
    act(() => {
      pending = result.current.sendMessage('nova conversa')
    })
    sessionId = savedId
    rerender()
    release()
    await act(() => pending)
    await waitFor(() => expect(result.current.isLoadingHistory).toBe(false))
    expect(result.current.sessionId).toBe(savedId)
    expect(result.current.messages.map((m) => m.text)).toEqual(['primeira', 'resposta A'])
  })
})

describe('DolfinhosProvider com sessão controlada pelo host', () => {
  it('ao montar com uma sessão salva, carrega o histórico e não avisa que a sessão sumiu', async () => {
    const api = backend([{ text: 'resposta salva' }])
    const first = renderHook(() => useDolfinhos(), {
      wrapper: wrapper({ endpoint: 'http://crm.test/dolfinhos', headers: { authorization: 'Bearer ok' }, fetch: api.fetch }),
    })
    await act(() => first.result.current.sendMessage('oi'))
    const saved = first.result.current.sessionId!
    first.unmount()

    // Host como o do MaisCRM: guarda a sessão no próprio estado.
    const changes: (string | null)[] = []
    function Host({ children }: { children: ReactNode }) {
      const [sessionId, setSessionId] = useState<string | null>(saved)
      return (
        <DolfinhosProvider
          endpoint="http://crm.test/dolfinhos"
          headers={{ authorization: 'Bearer ok' }}
          fetch={api.fetch}
          sessionId={sessionId}
          onSessionIdChange={(id) => {
            changes.push(id)
            setSessionId(id)
          }}
        >
          {children}
        </DolfinhosProvider>
      )
    }
    const { result } = renderHook(() => useDolfinhos(), { wrapper: Host })

    await waitFor(() => expect(result.current.isLoadingHistory).toBe(false))
    expect(changes).toEqual([])
    expect(result.current.sessionId).toBe(saved)
    expect(result.current.messages.map((m) => m.text)).toEqual(['oi', 'resposta salva'])
  })
})
