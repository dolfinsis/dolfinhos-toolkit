import { createInMemoryAdapter, createInMemoryOperatorStore, createPod, OperatorConflictError } from '@dolfinhos/core';
import { describe, expect, it } from 'vitest';
import { scriptedModel } from '../../core/test/helpers.js';
import { createDolfinhos, SettingsValidationError } from '../src/index.js';

function setup() {
  const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model: scriptedModel([]), systemPrompt: 's' }] });
  return createDolfinhos({ pod, memory: createInMemoryAdapter(), operators: createInMemoryOperatorStore() });
}

describe('operadores pelo cliente', () => {
  it('a lista começa com o chefe; criar gera id, rosto e autor', async () => {
    const d = setup();
    expect((await d.operators.list('t1')).map((o) => o.id)).toEqual(['chefe']);
    const marina = await d.operators.save('t1', { name: 'Marina', role: 'Atendimento N1', capabilities: [{ tags: ['chamados'] }] }, 'ana');
    expect(marina).toMatchObject({ id: 'marina', status: 'active', createdBy: { type: 'user', id: 'ana' }, version: 1 });
    expect(marina.avatar.color).toMatch(/^#/);
    // Mesmo nome não sobrescreve.
    expect((await d.operators.save('t1', { name: 'Marina', role: 'N2' }, 'ana')).id).toBe('marina-2');
    // Outra empresa não vê.
    expect((await d.operators.list('t2')).map((o) => o.id)).toEqual(['chefe']);
  });

  it('edita com versão, guarda o autor original e protege o chefe', async () => {
    const d = setup();
    const marina = await d.operators.save('t1', { name: 'Marina', role: 'N1' }, 'ana');
    const edited = await d.operators.save('t1', { id: 'marina', version: 1, name: 'Marina', role: 'N2', status: 'paused' }, 'bia');
    expect(edited).toMatchObject({ role: 'N2', status: 'paused', version: 2, updatedBy: 'bia', createdBy: { id: 'ana' }, avatar: marina.avatar });
    await expect(d.operators.save('t1', { id: 'marina', version: 1, name: 'x', role: 'y' })).rejects.toBeInstanceOf(OperatorConflictError);

    await expect(d.operators.save('t1', { id: 'chefe', version: 1, name: 'Dolfo', role: 'Chefe', status: 'paused' })).rejects.toBeInstanceOf(SettingsValidationError);
    expect(await d.operators.save('t1', { id: 'chefe', version: 1, name: 'Dolfo', role: 'Chefe' })).toMatchObject({ name: 'Dolfo', status: 'active' });
    await expect(d.operators.save('t1', { id: 'chefe', name: 'Outro', role: 'x' })).rejects.toBeInstanceOf(SettingsValidationError);
    await expect(d.operators.save('t1', { id: 'fantasma', version: 1, name: 'x', role: 'y' })).rejects.toBeInstanceOf(SettingsValidationError);
    await expect(d.operators.save('t1', { name: '', role: 'y' })).rejects.toBeInstanceOf(SettingsValidationError);
  });
});
