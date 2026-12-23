import { describe, expect, it, vi } from 'vitest';
import { caseFileName, recordEval, runEvals } from '../src/eval.js';

describe('eval', () => {
  it('grava pela rota da aplicação e repete cada caso, mostrando o que mudou', async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer tk');
      const body = JSON.parse(String(init?.body));
      calls.push({ url, body });
      if (url.endsWith('/evals/record')) return Response.json({ version: 1, name: body.name ?? body.sessionId, messages: ['oi'] });
      if (url.endsWith('/evals/run'))
        return Response.json(
          body.name === 'cancelar'
            ? { name: 'cancelar', passed: false, differences: [{ tool: 'cancelar_pedido', expected: 'asked', actual: 'denied' }] }
            : { name: body.name, passed: true, differences: [] },
        );
      return new Response(null, { status: 404 });
    }) as unknown as typeof fetch;

    const recorded = await recordEval({ url: 'http://app/dolfinhos/', token: 'tk', sessionId: 's1', name: 'cancelar', fetch: fetchImpl });
    expect(calls[0]).toEqual({ url: 'http://app/dolfinhos/evals/record', body: { sessionId: 's1', name: 'cancelar' } });

    const lines: string[] = [];
    const result = await runEvals({ url: 'http://app/dolfinhos', token: 'tk', cases: [recorded, { name: 'oi' }], fetch: fetchImpl, log: (l) => lines.push(l) });
    expect(result.failed).toBe(1);
    expect(lines).toEqual(['CHANGED cancelar', '        cancelar_pedido: was "asked for approval", now "blocked by a rule or limit"', 'ok      oi']);
  });

  it('erro da aplicação vira mensagem clara', async () => {
    const fetchImpl = (async () => Response.json({ error: { message: 'Sessão não encontrada.' } }, { status: 404 })) as unknown as typeof fetch;
    await expect(recordEval({ url: 'http://app/dolfinhos', token: 'tk', sessionId: 'x', fetch: fetchImpl })).rejects.toThrow('Sessão não encontrada.');
  });

  it('nome de arquivo sem acento nem símbolo', () => {
    expect(caseFileName('Cancelar pedido pago — São Paulo!')).toBe('cancelar-pedido-pago-sao-paulo.json');
    expect(caseFileName('***')).toBe('case.json');
  });
});
