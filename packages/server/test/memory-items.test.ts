import { createInMemoryAdapter, createInMemoryMemoryItemStore, createPod, defineTool } from '@dolfinhos/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { scriptedModel } from '../../core/test/helpers.js';
import { createDolfinhos, SettingsValidationError } from '../src/index.js';

const ctx = { actor: { type: 'user' as const, id: 'ana', tenantId: 't1', name: 'Ana' }, channel: 'app' };

function setup(steps: Parameters<typeof scriptedModel>[0]) {
  const sent: string[] = [];
  const tools = [
    defineTool({ name: 'whatsapp_enviar', title: 'Enviar WhatsApp', kind: 'send', tags: ['whatsapp'], description: 'Envia.', parameters: z.object({ texto: z.string() }), execute: ({ texto }) => (sent.push(texto), 'enviado') }),
    defineTool({ name: 'atualizar_pedido', title: 'Atualizar pedido', kind: 'update', description: 'Atualiza.', parameters: z.object({ id: z.string() }), execute: () => 'ok' }),
    defineTool({ name: 'ver_pedido', title: 'Ver pedido', kind: 'read', description: 'Vê.', parameters: z.object({ id: z.string() }), execute: () => 'ok' }),
  ];
  const pod = createPod({ name: 'p', entryAgentId: 'a', capabilities: tools, agents: [{ id: 'a', name: 'A', model: scriptedModel(steps), systemPrompt: 's', capabilities: { names: tools.map((t) => t.name) } }] });
  const memoryItems = createInMemoryMemoryItemStore();
  const d = createDolfinhos({ pod, memory: createInMemoryAdapter(), memoryItems, episodes: true, policies: [{ match: { kind: ['send', 'update'] }, mode: 'auto' }] });
  return { d, memoryItems, sent };
}

describe('memória de processos no servidor', () => {
  it('restrição aprovada com bloqueio nega a ação de verdade', async () => {
    const { d, sent } = setup([{ toolCalls: [{ name: 'whatsapp_enviar', input: { texto: 'segue o boleto' } }] }, { text: 'Não posso enviar por WhatsApp.' }]);
    await d.memoryItems.save('t1', { kind: 'restriction', title: 'Boleto', text: 'Nunca enviar boleto por WhatsApp.', deny: { capability: 'whatsapp_enviar' } }, ctx.actor);
    const result = await d.chat({ ctx, message: 'mande o boleto pelo WhatsApp' });
    expect(sent).toEqual([]);
    expect(result.events.find((e) => e.type === 'tool.result')).toMatchObject({ output: { denied: true, reason: 'Nunca enviar boleto por WhatsApp.' } });
  });

  it('proposta só bloqueia depois de aprovada; a tela valida o formato', async () => {
    const { d } = setup([]);
    const proposed = await d.memoryItems.save('t1', { kind: 'restriction', title: 'Boleto', text: 'Nunca enviar boleto por WhatsApp.', status: 'proposed', reason: 'Cliente reclamou' }, ctx.actor);
    expect(proposed).toMatchObject({ status: 'proposed', createdBy: { id: 'ana' }, reviewedBy: 'Ana' });
    const approved = await d.memoryItems.save('t1', { ...proposed, status: 'active' }, { type: 'user', id: 'bia', name: 'Bia' });
    expect(approved).toMatchObject({ id: proposed.id, status: 'active', createdBy: { id: 'ana' }, reviewedBy: 'Bia', reason: 'Cliente reclamou' });
    await expect(d.memoryItems.save('t1', { kind: 'nada', title: 'x', text: 'yyy' })).rejects.toBeInstanceOf(SettingsValidationError);
    await expect(d.memoryItems.save('t1', { id: 'fantasma', kind: 'procedure', title: 'xx', text: 'yyy' })).rejects.toThrow(/não existe/);
    expect(await d.memoryItems.list('t2')).toEqual([]);
  });

  it('grava o episódio quando algo foi alterado, no escopo da pessoa; consulta não vira episódio', async () => {
    const { d, memoryItems } = setup([
      { toolCalls: [{ name: 'ver_pedido', input: { id: '9' } }] },
      { text: 'O pedido 9 está em separação.' },
      { toolCalls: [{ name: 'atualizar_pedido', input: { id: '9' } }] },
      { text: 'Pedido 9 atualizado para entregue.' },
    ]);
    await d.chat({ ctx, message: 'como está o pedido 9?' });
    expect(await memoryItems.list({ tenantId: 't1', kind: 'episode' })).toEqual([]);
    await d.chat({ ctx, message: 'marque o pedido 9 como entregue' });
    const [episode] = await memoryItems.list({ tenantId: 't1', kind: 'episode' });
    expect(episode).toMatchObject({
      scope: { type: 'user', id: 'ana', label: 'Ana' },
      title: 'marque o pedido 9 como entregue',
      text: 'Pedido: marque o pedido 9 como entregue\nFeito: Atualizar pedido\nResposta: Pedido 9 atualizado para entregue.',
    });
  });
});
