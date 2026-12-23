import { pathTarget, screenInfo } from '../src/tool.js';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { z as z3 } from 'zod/v3';
import { defineTool, toolJsonSchema } from '../src/index.js';

describe('schemas do zod 3 da aplicação', () => {
  it('mostram os campos e continuam validando', async () => {
    const parameters = z3.object({ titulo: z3.string(), valor: z3.number().optional() });
    const tool = defineTool({ name: 'criar', description: 'Cria.', parameters: parameters as never, execute: async () => null });
    expect(toolJsonSchema(tool.parameters)).toMatchObject({ type: 'object', properties: { titulo: { type: 'string' }, valor: { type: 'number' } }, required: ['titulo'] });
    expect((await tool.parameters.safeParseAsync({ titulo: 1 })).success).toBe(false);
  });
});

describe('item que a ação mexe', () => {
  it('sai do caminho da rota: o recurso antes do primeiro parâmetro', () => {
    expect(pathTarget('/api/v1/deals/:id/move', { id: 4 })).toBe('deals:4');
    expect(pathTarget('/crm/deals/{deal_id}/notes/{note_id}', { deal_id: 'a', note_id: 'b' })).toBe('deals:a');
    expect(pathTarget('/deals', {})).toBe('deals');
    expect(pathTarget('/deals/:id', { id: 4 }, 'negocio')).toBe('negocio:4');
    expect(pathTarget('/:id', { id: 4 })).toBeUndefined();
  });

  it('ferramenta escrita à mão usa entity e id; passo interno não aparece na tela', () => {
    const tool = (extra: object) => defineTool({ name: 'x', description: 'x', parameters: z.object({}), execute: () => 1, ...extra });
    expect(screenInfo(tool({ entity: 'card' }), { id: 7 })).toEqual({ kind: 'action', target: 'card:7' });
    expect(screenInfo(tool({ kind: 'read' }), {})).toEqual({ kind: 'read' });
    expect(screenInfo(tool({ internal: true, entity: 'card' }), { id: 7 })).toEqual({});
  });
});
