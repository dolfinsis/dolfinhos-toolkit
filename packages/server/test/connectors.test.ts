import { connectorTools, createInMemoryAdapter, createInMemoryAuditStore, createInMemoryCredentialStore, createOrchestrator, defineConnector, defineTool, toolRules } from '@dolfinhos/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { scriptedModel } from '../../core/test/helpers.js';
import { ConnectorValidationError, createDolfinhos } from '../src/index.js';

const tested: Array<Record<string, string>> = [];
const crm = defineConnector({
  id: 'crm',
  label: 'CRM',
  description: 'Contatos do CRM.',
  fields: [
    { name: 'url', label: 'Endereço' },
    { name: 'token', label: 'Token', secret: true },
    { name: 'plano', label: 'Plano', optional: true, options: [{ value: 'pro', label: 'Pro' }] },
  ],
  async test(values) {
    tested.push(values);
    return values.token === 'token-certo-1234' ? true : 'O CRM recusou o token.';
  },
  tools: (values) => [
    defineTool({ name: 'crm_contatos', title: 'Ver contatos', kind: 'read', description: 'x', parameters: z.object({}), execute: async (_i, ctx) => (await values(ctx)).url }),
  ],
});

function setup() {
  const store = createInMemoryCredentialStore();
  const audit = createInMemoryAuditStore();
  const d = createDolfinhos({
    pod: createOrchestrator({ name: 'app', capabilities: connectorTools([crm], store), model: scriptedModel([]) }),
    memory: createInMemoryAdapter(),
    credentials: { store },
    connectors: [crm],
    audit,
  });
  return { d, store, audit };
}

describe('assistente de conectores', () => {
  it('testa, liga, esconde o segredo e só mostra a ação para a empresa que ligou', async () => {
    const { d, store, audit } = setup();
    expect(await d.connectors.list('t1')).toMatchObject([{ id: 'crm', status: 'off', values: {}, actions: [{ name: 'crm_contatos', title: 'Ver contatos' }] }]);

    expect(await d.connectors.test('t1', 'crm', { url: 'https://crm.exemplo', token: 'errado-000' })).toEqual({ ok: false, message: 'O CRM recusou o token.' });
    await expect(d.connectors.save('t1', 'crm', { url: 'https://crm.exemplo', token: 'errado-000' })).rejects.toThrow('O CRM recusou o token.');

    const saved = await d.connectors.save('t1', 'crm', { url: ' https://crm.exemplo ', token: 'token-certo-1234', extra: 'ignorado' }, { type: 'user', id: 'ana' });
    expect(saved).toMatchObject({ status: 'on', values: { url: 'https://crm.exemplo', token: '••••1234' } });
    expect(JSON.stringify(await d.connectors.list('t1'))).not.toContain('token-certo');
    expect(JSON.parse((await store.get('t1', 'conector:crm'))!)).toEqual({ enabled: true, values: { url: 'https://crm.exemplo', token: 'token-certo-1234' } });

    // A ação só aparece para quem ligou, e some quando desliga.
    const [tool] = connectorTools([crm], store);
    const can = (tenantId: string) => tool!.canExecute!({ tenantId });
    expect(await can('t1')).toBe(true);
    expect(await can('t2')).toBe(false);
    expect(toolRules(tool!).some((r) => r.mode === 'deny')).toBe(true);
    expect(await d.connectors.setEnabled('t1', 'crm', false)).toMatchObject({ status: 'paused' });
    expect(await can('t1')).toBe(false);
    await expect(tool!.execute({}, { tenantId: 't1' }, {} as never)).rejects.toThrow('não está ligado');

    const entries = await audit.list({ tenantId: 't1' });
    expect(entries.map((e) => e.capability)).toContain('conector_crm');
    expect(JSON.stringify(entries)).not.toContain('token-certo');
  });

  it('segredo em branco reaproveita o salvo; campos obrigatórios e opções são conferidos', async () => {
    const { d } = setup();
    await d.connectors.save('t1', 'crm', { url: 'https://a', token: 'token-certo-1234' });
    tested.length = 0;
    expect(await d.connectors.save('t1', 'crm', { url: 'https://b', token: '' })).toMatchObject({ values: { url: 'https://b', token: '••••1234' } });
    expect(tested[0]).toEqual({ url: 'https://b', token: 'token-certo-1234' });

    await expect(d.connectors.test('t1', 'crm', { token: 'x' })).rejects.toThrow('Preencha "Endereço".');
    await expect(d.connectors.test('t1', 'crm', { url: 'a', plano: 'gratis' })).rejects.toThrow('Escolha uma opção em "Plano".');
    await expect(d.connectors.test('t1', 'crm', { url: 'a\nb' })).rejects.toBeInstanceOf(ConnectorValidationError);
    await expect(d.connectors.test('t1', 'nada', {})).rejects.toThrow('Conector desconhecido');
    await expect(d.connectors.setEnabled('t2', 'crm', true)).rejects.toThrow('Configure o conector');

    await d.connectors.remove('t1', 'crm');
    expect((await d.connectors.list('t1'))[0]!.status).toBe('off');
  });

  it('sem cofre de credenciais, recusa na subida', () => {
    expect(() => createDolfinhos({ pod: createOrchestrator({ name: 'app', capabilities: [], model: scriptedModel([]) }), memory: createInMemoryAdapter(), connectors: [crm] })).toThrow('credentials');
  });
});
