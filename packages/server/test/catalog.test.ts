import { avatarFromSeed, createInMemoryAdapter, createInMemoryCatalogStore, createInMemoryOperatorStore, createOrchestrator, defineTool } from '@dolfinhos/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { scriptedModel } from '../../core/test/helpers.js';
import { createDolfinhos } from '../src/index.js';

const tool = (name: string, tags: string[], kind: 'read' | 'delete' = 'read') => defineTool({ name, kind, tags, description: 'x', parameters: z.object({}), execute: () => null });

describe('capacidades entre subidas', () => {
  it('aponta o que mudou desde a última subida e quais operadores da empresa perderam ações', async () => {
    const catalog = createInMemoryCatalogStore();
    const operators = createInMemoryOperatorStore();
    await operators.save({ id: 'lia', tenantId: 't1', name: 'Lia', role: 'Fiscal', avatar: avatarFromSeed('lia'), capabilities: [{ names: ['emitir_nota', 'cancelar_nota'] }], restrictions: [], status: 'active', createdBy: { type: 'user', id: 'ana' } });
    const boot = (tools: ReturnType<typeof tool>[]) =>
      createDolfinhos({ pod: createOrchestrator({ name: 'app', capabilities: tools, model: scriptedModel([]), operators: { store: operators } }), memory: createInMemoryAdapter(), operators, catalog });

    expect(await boot([tool('emitir_nota', ['fiscal']), tool('cancelar_nota', ['fiscal'])]).catalog.sync()).toBeNull();
    const now = boot([tool('emitir_nota', ['fiscal'], 'delete'), tool('ver_pedido', ['pedidos'])]);
    expect(await now.catalog.sync()).toMatchObject({ added: ['ver_pedido'], removed: ['cancelar_nota'], changed: [{ name: 'emitir_nota', fields: ['kind', 'risk'] }] });

    const changes = await now.catalog.changes('t1');
    expect(changes.history).toHaveLength(1);
    expect(changes.operators).toEqual([{ operatorId: 'lia', empty: false, missing: ['cancelar_nota'] }]);
    expect((await now.catalog.changes('t2')).operators).toEqual([]);
  });

  it('sem armazenamento, não faz nada', async () => {
    const d = createDolfinhos({ pod: createOrchestrator({ name: 'app', capabilities: [tool('a', [])], model: scriptedModel([]) }), memory: createInMemoryAdapter() });
    expect(await d.catalog.sync()).toBeNull();
    expect(await d.catalog.changes(null)).toEqual({ history: [], operators: [] });
  });
});
