import { createInMemoryAdapter, createInMemoryAuditStore, createInMemoryCredentialStore, createPod, redactSecrets } from '@dolfinhos/core';
import { describe, expect, it, vi } from 'vitest';
import { scriptedModel } from '../../core/test/helpers.js';
import { createDolfinhos, CredentialValidationError } from '../src/index.js';

function setup() {
  const pod = createPod({ name: 'p', entryAgentId: 'a', agents: [{ id: 'a', name: 'A', model: scriptedModel([]), systemPrompt: 's' }] });
  const validate = vi.fn(async (value: string) => (value.endsWith('ok') ? (true as const) : 'A DeepSeek recusou esta chave.'));
  const store = createInMemoryCredentialStore();
  const audit = createInMemoryAuditStore();
  const dolfinhos = createDolfinhos({
    pod,
    memory: createInMemoryAdapter(),
    audit,
    credentials: { store, maxAttempts: 4, providers: { deepseek: { label: 'DeepSeek', description: 'Chave da API', whenMissing: 'Usa a conta da plataforma.', validate } } },
  });
  return { dolfinhos, validate, audit };
}

describe('chaves de API por empresa', () => {
  it('testa antes de salvar; a lista mostra só o final; cada empresa tem a sua', async () => {
    const { dolfinhos, validate } = setup();
    expect(await dolfinhos.credentials.list('t1')).toEqual([{ name: 'deepseek', label: 'DeepSeek', description: 'Chave da API', whenMissing: 'Usa a conta da plataforma.', configured: false }]);

    await expect(dolfinhos.credentials.set('t1', 'deepseek', 'sk-invalida-xx')).rejects.toThrow('A DeepSeek recusou esta chave.');
    await expect(dolfinhos.credentials.set('t1', 'deepseek', 'sk com espaco ok')).rejects.toBeInstanceOf(CredentialValidationError);
    await expect(dolfinhos.credentials.set('t1', 'openai', 'sk-qualquer-ok')).rejects.toThrow('Provedor desconhecido');
    await expect(dolfinhos.credentials.set('t1', 'constructor', 'sk-qualquer-ok')).rejects.toThrow('Provedor desconhecido');
    expect(validate).toHaveBeenCalledTimes(1);

    await dolfinhos.credentials.set('t1', 'deepseek', '  sk-da-empresa-ok  ', 'ana', { type: 'user', id: 'ana' });
    const list = await dolfinhos.credentials.list('t1');
    expect(list[0]).toMatchObject({ configured: true, last4: 'a-ok', updatedBy: 'ana' });
    expect(JSON.stringify(list)).not.toContain('sk-da-empresa');
    expect(await dolfinhos.credentials.get('t1', 'deepseek')).toBe('sk-da-empresa-ok');
    expect(await dolfinhos.credentials.get('t2', 'deepseek')).toBeNull();

    await dolfinhos.credentials.remove('t1', 'deepseek', { type: 'user', id: 'bia' });
    expect((await dolfinhos.credentials.list('t1'))[0]!.configured).toBe(false);
  });

  it('troca de chave vai para a auditoria sem a chave; limite de tentativas por empresa', async () => {
    const { dolfinhos, audit, validate } = setup();
    await dolfinhos.credentials.set('t1', 'deepseek', 'sk-da-empresa-ok', 'ana', { type: 'user', id: 'ana' });
    await dolfinhos.credentials.remove('t1', 'deepseek', { type: 'user', id: 'bia' });
    const records = await audit.list({ tenantId: 't1' });
    expect(records.map((r) => [r.capability, r.kind, r.actor?.id])).toEqual([
      ['chave_de_api_deepseek', 'delete', 'bia'],
      ['chave_de_api_deepseek', 'update', 'ana'],
    ]);
    expect(JSON.stringify(records)).not.toContain('sk-da-empresa');
    expect(records[1]!.input).toEqual({ provedor: 'deepseek', final: 'a-ok' });

    await expect(dolfinhos.credentials.set('t1', 'deepseek', 'sk-com\u0000nulo-ok')).rejects.toThrow('sem espaços');
    for (let i = 0; i < 3; i++) await dolfinhos.credentials.set('t1', 'deepseek', `sk-tentativa-${i}-ruim`).catch(() => {});
    await expect(dolfinhos.credentials.set('t1', 'deepseek', 'sk-mais-uma-ok')).rejects.toThrow('Muitas tentativas');
    expect(validate).toHaveBeenCalledTimes(4);
    // Outra empresa não é afetada.
    await expect(dolfinhos.credentials.set('t2', 'deepseek', 'sk-outra-empresa-ok')).resolves.toMatchObject({ last4: 'a-ok' });
  });

  it('mensagens de erro não levam nada que pareça chave', () => {
    expect(redactSecrets('Invalid header value: "Bearer sk-abc123def456ghi"')).toBe('Invalid header value: "Bearer [chave oculta]"');
    expect(redactSecrets('chave sk-proj-1234567890abcd recusada')).toBe('chave sk-[chave oculta] recusada');
    expect(redactSecrets('{"api_key":"abcdefghijklmnop"}')).toBe('{"api_key":"[chave oculta]"}');
    expect(redactSecrets('Authentication Fails, Your api key: ****ab12 is invalid')).toBe('Authentication Fails, Your api key: ****ab12 is invalid');
  });
});
