import { describe, expect, it, vi } from 'vitest';
import { generate } from '../src/generate.js';

function fakeApp() {
  const describeCalls: string[][] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer tk');
    if (url.endsWith('/capabilities')) return Response.json([{ name: 'pipes_create', http: 'POST /pipes' }, { name: 'pipes_list', http: 'GET /pipes' }, { name: 'cards_move', http: 'POST /cards/:id/move' }, { name: 'lembrar' }]);
    if (url.endsWith('/capabilities/describe')) {
      const { names } = JSON.parse(String(init?.body)) as { names: string[] };
      describeCalls.push(names);
      return Response.json(Object.fromEntries(names.map((n) => [n, { title: `T ${n}`, description: 'd', kind: 'read', risk: 'low' }])));
    }
    return new Response(null, { status: 404 });
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, describeCalls };
}

describe('generate', () => {
  it('descreve só o que falta, preserva o que o time escreveu e aponta o obsoleto', async () => {
    const { fetchImpl, describeCalls } = fakeApp();
    const current = { pipes_list: { title: 'Listar processos (ajustado à mão)' }, antigo_removido: { title: 'x' } };
    const result = await generate({ url: 'http://app/dolfinhos/', token: 'tk', current, fetch: fetchImpl });

    expect(describeCalls).toEqual([['pipes_create', 'cards_move']]);
    expect(result.catalog.pipes_list).toEqual({ title: 'Listar processos (ajustado à mão)' });
    expect(result.catalog.cards_move).toMatchObject({ title: 'T cards_move' });
    expect(Object.keys(result.catalog)).toEqual(['antigo_removido', 'cards_move', 'pipes_create', 'pipes_list']);
    expect(result.obsolete).toEqual(['antigo_removido']);
    expect(result.failed).toEqual([]);
  });

  it('com --all regera o texto, mas mantém tipo, risco e ignore revisados à mão', async () => {
    const { fetchImpl } = fakeApp();
    const current = { pipes_create: { title: 'velho', kind: 'create', risk: 'high' }, pipes_list: { title: 'velho', ignore: true } };
    const result = await generate({ url: 'http://app/dolfinhos', token: 'tk', current, all: true, fetch: fetchImpl });
    expect(result.catalog.pipes_list).toMatchObject({ title: 'T pipes_list', ignore: true });
    expect(result.catalog.pipes_create).toMatchObject({ title: 'T pipes_create', kind: 'create', risk: 'high' });
  });

  it('erro da aplicação vira mensagem clara', async () => {
    const fetchImpl = (async () => Response.json({ error: { message: 'Só quem administra a empresa pode fazer isso.' } }, { status: 403 })) as unknown as typeof fetch;
    await expect(generate({ url: 'http://app/dolfinhos', token: 'tk', current: {}, fetch: fetchImpl })).rejects.toThrow(/administra/);
  });
});

describe('generate --check', () => {
  it('aponta o que falta e o que sobrou, sem pedir descrições', async () => {
    const { fetchImpl, describeCalls } = fakeApp();
    const { checkCatalog } = await import('../src/generate.js');
    const result = await checkCatalog({ url: 'http://app/dolfinhos', token: 'tk', current: { pipes_list: {}, cards_move: { reviewed: false }, antigo: { reviewed: false } }, fetch: fetchImpl });
    expect(result).toEqual({ missing: ['pipes_create'], obsolete: ['antigo'], unreviewed: ['cards_move'] });
    expect(describeCalls).toEqual([]);
    expect(await checkCatalog({ url: 'http://app/dolfinhos', token: 'tk', current: { pipes_list: {}, cards_move: {}, pipes_create: {} }, fetch: fetchImpl })).toEqual({ missing: [], obsolete: [], unreviewed: [] });
  });
});
