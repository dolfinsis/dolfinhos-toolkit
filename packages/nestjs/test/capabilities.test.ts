import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildCapabilities, inputSchemaOf, loadCapabilitiesFile, pathParams, requestOf, safeName, type RouteInfo } from '../src/index.js';

const route = (over: Partial<RouteInfo>): RouteInfo => ({ controller: 'ItemsController', handler: 'archive', method: 'POST', path: '/items/:id/archive', params: {}, queryFields: {}, meta: {}, ...over });
const call = async () => ({});

describe('caminhos', () => {
  it('recusa "." e ".." em parâmetros de caminho, na validação e na montagem', () => {
    const r = route({});
    expect(inputSchemaOf(r).safeParse({ id: '..' }).success).toBe(false);
    expect(inputSchemaOf(r).safeParse({ id: '.' }).success).toBe(false);
    expect(inputSchemaOf(r).safeParse({ id: 'a..b' }).success).toBe(true);
    expect(() => requestOf(r, { id: '..' })).toThrow(/inválido/);
    expect(requestOf(r, { id: '%2e%2e' })).toBe('/items/%252e%252e/archive'); // codificado: não vira ponto
  });

  it('aceita vários parâmetros num trecho e query com lista', () => {
    const r = route({ method: 'GET', path: '/files/:name.:ext', queryFields: { tag: undefined } });
    expect(pathParams(r.path)).toEqual(['name', 'ext']);
    expect(requestOf(r, { name: 'contrato', ext: 'pdf', tag: ['a', 'b'] })).toBe('/files/contrato.pdf?tag=a&tag=b');
  });
});

describe('nomes', () => {
  it('sanitiza, evita o prefixo das transferências e trunca com sufixo estável', () => {
    expect(safeName('transfer_to_account')).toBe('op_transfer_to_account');
    expect(safeName('pipes.create pipe!')).toBe('pipes_create_pipe');
    const long = 'x'.repeat(100);
    expect(safeName(long)).toHaveLength(64);
    expect(safeName(long)).toBe(safeName(long));
    expect(safeName(long)).not.toBe(safeName(`${long}y`));
  });
});

describe('precedência e coerência', () => {
  it('arquivo < decorador < configuração; tipo incoerente com o verbo é corrigido', () => {
    const warnings: string[] = [];
    const [archive, remove] = buildCapabilities(
      [
        route({ meta: { title: 'Arquivar (decorador)' } }),
        route({ handler: 'remove', method: 'DELETE', path: '/items/:id' }),
      ],
      {
        call,
        fileOverrides: { items_archive: { title: 'Arquivar (arquivo)', kind: 'read', description: 'do arquivo' }, items_remove: { kind: 'update' } },
        overrides: { items_archive: { description: 'da configuração' } },
        warn: (m) => warnings.push(m),
      },
    );
    expect(archive!.tool).toMatchObject({ title: 'Arquivar (decorador)', description: 'da configuração', kind: 'action' });
    expect(remove!.tool.kind).toBe('delete');
    expect(warnings).toHaveLength(2);
  });
});

describe('arquivo de capacidades', () => {
  it('falha fechado: caminho indicado inexistente ou conteúdo inválido impedem a subida', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dolfinhos-'));
    const warn = () => {};
    await expect(loadCapabilitiesFile(join(dir, 'nao-existe.json'), warn)).rejects.toThrow(/não consegui ler/);
    const bad = join(dir, 'ruim.json');
    await writeFile(bad, JSON.stringify({ items_archive: { ignore: 'sim' } }));
    await expect(loadCapabilitiesFile(bad, warn)).rejects.toThrow(/inválido/);
    const good = join(dir, 'bom.json');
    await writeFile(good, JSON.stringify({ items_archive: { ignore: true } }));
    expect(await loadCapabilitiesFile(good, warn)).toEqual({ items_archive: { ignore: true } });
  });
});

