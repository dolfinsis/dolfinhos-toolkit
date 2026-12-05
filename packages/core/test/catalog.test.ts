import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createInMemoryCatalogStore, defineTool, operatorCatalogIssues, syncCatalog } from '../src/index.js';

const tool = (name: string, extra: Partial<Parameters<typeof defineTool>[0]> = {}) =>
  defineTool({ name, kind: 'read', tags: ['pedidos'], description: 'x', parameters: z.object({ id: z.string() }), execute: () => null, ...extra } as Parameters<typeof defineTool>[0]);

describe('diferença de capacidades entre subidas', () => {
  it('na primeira vez só tira a foto; depois aponta o que entrou, saiu e mudou', async () => {
    const store = createInMemoryCatalogStore();
    const v1 = [tool('ver_pedido'), tool('cancelar_pedido', { kind: 'update' }), tool('listar_clientes', { tags: ['clientes'] })];
    expect(await syncCatalog(store, v1, new Date('2026-12-01T10:00:00Z'))).toBeNull();
    expect(await syncCatalog(store, v1)).toBeNull();

    const v2 = [
      // Só o texto de ajuda mudou: não conta.
      tool('ver_pedido', { parameters: z.object({ id: z.string().describe('O número do pedido') }) }),
      tool('cancelar_pedido', { kind: 'delete', parameters: z.object({ pedidoId: z.string() }) }),
      tool('emitir_nota', { kind: 'create' }),
    ];
    const diff = await syncCatalog(store, v2, new Date('2026-12-04T10:00:00Z'));
    expect(diff).toEqual({
      at: '2026-12-04T10:00:00.000Z',
      added: ['emitir_nota'],
      removed: ['listar_clientes'],
      changed: [{ name: 'cancelar_pedido', fields: ['kind', 'risk', 'parameters'], before: { kind: 'update', risk: 'medium' }, after: { kind: 'delete', risk: 'high' } }],
    });
    expect((await store.get())!.history).toEqual([diff]);
    expect(await syncCatalog(store, v2)).toBeNull();
  });

  it('marca operadores sem nenhuma ação ou com ações citadas que sumiram; nunca o chefe', () => {
    const tools = [tool('ver_pedido'), tool('emitir_nota', { tags: ['fiscal'] })];
    const issues = operatorCatalogIssues(
      [
        { id: 'chefe', capabilities: [] },
        { id: 'marina', capabilities: [{ tags: ['pedidos'] }] },
        { id: 'caio', capabilities: [{ tags: ['clientes'] }] },
        { id: 'lia', capabilities: [{ names: ['emitir_nota', 'cancelar_nota', 'fiscal_*'] }] },
      ],
      tools,
    );
    expect(issues).toEqual([
      { operatorId: 'caio', empty: true, missing: [] },
      { operatorId: 'lia', empty: false, missing: ['cancelar_nota'] },
    ]);
  });
});
