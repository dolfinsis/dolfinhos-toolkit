import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  createInMemoryAuditStore,
  createInMemoryKnowledgeStore,
  createInMemorySettingsStore,
  defineTool,
  type Actor,
} from '@dolfinhos/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createDolfinhos, createMcpServer, toFetchMcpHandler, toNodeMcpHandler } from '../src/index.js';

type Ctx = { tenantId: string; userId: string; actor: Actor };

const ana: Ctx = { tenantId: 't1', userId: 'ana', actor: { type: 'user', id: 'ana', tenantId: 't1', name: 'Ana', roles: ['ADMIN'] } };
const bia: Ctx = { tenantId: 't2', userId: 'bia', actor: { type: 'user', id: 'bia', tenantId: 't2', name: 'Bia', roles: ['ENGENHEIRO'] } };

function makeTools() {
  const listarObras = defineTool({
    name: 'obras_listar',
    title: 'Listar obras',
    description: 'Lista as obras da construtora.',
    kind: 'read',
    tags: ['obras'],
    entity: 'obra',
    parameters: z.object({ status: z.string().optional() }),
    execute: async ({ status }, ctx: Ctx) => ({ tenant: ctx.tenantId, obras: [{ id: 'o1', nome: 'Torre Sul', status: status ?? 'em_andamento' }] }),
  });

  const criarMedicao = defineTool({
    name: 'medicoes_criar',
    title: 'Criar medição',
    description: 'Registra uma medição de obra.',
    kind: 'create',
    tags: ['medicoes'],
    entity: 'medicao',
    parameters: z.object({ obraId: z.string().min(1), valor: z.number().positive() }),
    execute: async ({ obraId, valor }) => ({ id: 'm1', obraId, valor }),
  });

  const excluirObra = defineTool({
    name: 'obras_excluir',
    title: 'Excluir obra',
    description: 'Exclui uma obra permanentemente.',
    kind: 'delete',
    risk: 'high',
    tags: ['obras'],
    entity: 'obra',
    parameters: z.object({ id: z.string().min(1) }),
    execute: async ({ id }) => ({ deleted: id }),
  });

  const falharSegredo = defineTool({
    name: 'diagnostico_erro',
    description: 'Simula falha com vazamento de chave.',
    kind: 'read',
    parameters: z.object({}),
    execute: async () => {
      throw new Error('Falha upstream com chave sk-secretkey123456789');
    },
  });

  return { listarObras, criarMedicao, excluirObra, falharSegredo };
}

describe('createMcpServer', () => {
  it('negocia initialize com instruções da aplicação + preferências da empresa e aceita notification com 202', async () => {
    const settings = createInMemorySettingsStore();
    await settings.set('t1', { rules: [], instructions: 'Use nomenclatura SINAPI e informe sempre o código da obra.' });
    const knowledge = createInMemoryKnowledgeStore();
    const { listarObras } = makeTools();

    const mcp = createMcpServer<Ctx>({
      name: 'sistema-de-obras',
      version: '2.0.0',
      capabilities: [listarObras],
      instructions: 'Valores estão em centavos.',
      settings,
      knowledge,
      prompts: [
        {
          name: 'analise_desvio',
          description: 'Analisa desvios de uma obra',
          args: { obraId: { description: 'ID da obra', required: true } },
          render: ({ obraId }) => `Analise os desvios de custo e prazo da obra ${obraId}.`,
        },
      ],
    });

    const init = await mcp.handle({
      ctx: ana,
      body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    });
    expect(init.status).toBe(200);
    expect(init.headers['mcp-protocol-version']).toBe('2025-06-18');
    expect(init.body).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2025-06-18',
        serverInfo: { name: 'sistema-de-obras', version: '2.0.0' },
        capabilities: { tools: {}, resources: {}, prompts: {} },
      },
    });
    const instructions = (init.body as { result: { instructions: string } }).result.instructions;
    expect(instructions).toContain('Valores estão em centavos.');
    expect(instructions).toContain('Use nomenclatura SINAPI');

    const notified = await mcp.handle({ ctx: ana, body: { jsonrpc: '2.0', method: 'notifications/initialized' } });
    expect(notified.status).toBe(202);
    expect(notified.body).toBeNull();
  });

  it('aplica políticas do canal mcp, respeita limites da empresa, whenInput e registra auditoria', async () => {
    const settings = createInMemorySettingsStore();
    const audit = createInMemoryAuditStore();
    const { listarObras, criarMedicao, excluirObra, falharSegredo } = makeTools();

    const mcp = createMcpServer<Ctx>({
      name: 'obras',
      capabilities: [listarObras, criarMedicao, excluirObra, falharSegredo],
      settings,
      audit,
      policies: [
        // Mesmo que a empresa libere medicoes_criar no MCP, acima de 10.000 volta a pedir aprovação.
        { match: { channel: 'mcp', capability: 'medicoes_criar' }, mode: 'ask', whenInput: ({ input }) => (input as { valor: number }).valor > 10_000 },
      ],
    });

    // Por padrão: só leituras ficam visíveis (create/delete são `ask`, bloqueados fail-closed no MCP).
    const initialTools = await mcp.listTools(ana);
    expect(initialTools.map((t) => t.name)).toEqual(['obras_listar', 'diagnostico_erro']);
    expect(initialTools[0]!.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });

    // Tentar chamar criação sem regra que libere -> erro e auditoria `denied` no canal `mcp`.
    const blocked = await mcp.callTool({ name: 'medicoes_criar', arguments: { obraId: 'o1', valor: 500 }, ctx: ana });
    expect(blocked.isError).toBe(true);
    expect(blocked.content[0]!.text).toContain('aprovação humana');

    // Empresa libera `medicoes_criar` (permitido por tenantOverridable) e tenta liberar `obras_excluir` (bloqueado pelo toolkit!).
    await settings.set('t1', {
      rules: [
        { match: { channel: 'mcp', capability: 'medicoes_criar' }, mode: 'auto' },
        { match: { channel: 'mcp', capability: 'obras_excluir' }, mode: 'auto' },
      ],
    });

    const afterRules = await mcp.listTools(ana);
    expect(afterRules.map((t) => t.name)).toEqual(['obras_listar', 'medicoes_criar', 'diagnostico_erro']);

    // Valor baixo executa; valor acima do limite cai no whenInput -> bloqueado no MCP.
    const created = await mcp.callTool({ name: 'medicoes_criar', arguments: { obraId: 'o1', valor: 500 }, ctx: ana });
    expect(created.isError).toBeUndefined();
    expect(JSON.parse(created.content[0]!.text)).toEqual({ id: 'm1', obraId: 'o1', valor: 500 });

    const overLimit = await mcp.callTool({ name: 'medicoes_criar', arguments: { obraId: 'o1', valor: 50_000 }, ctx: ana });
    expect(overLimit.isError).toBe(true);

    const deleteBlocked = await mcp.callTool({ name: 'obras_excluir', arguments: { id: 'o1' }, ctx: ana });
    expect(deleteBlocked.isError).toBe(true);

    // Erro em execução oculta segredos.
    const leaked = await mcp.callTool({ name: 'diagnostico_erro', arguments: {}, ctx: ana });
    expect(leaked.isError).toBe(true);
    expect(leaked.content[0]!.text).not.toContain('sk-secretkey123456789');
    expect(leaked.content[0]!.text).toContain('[chave oculta]');

    // Leitura e bloqueios aparecem na auditoria com channel: 'mcp'.
    await mcp.callTool({ name: 'obras_listar', arguments: {}, ctx: ana });
    const logs = await audit.list({ tenantId: 't1' });
    expect(logs.every((l) => l.channel === 'mcp')).toBe(true);
    expect(logs.some((l) => l.capability === 'obras_listar' && l.status === 'success')).toBe(true);
    expect(logs.some((l) => l.capability === 'obras_excluir' && l.decision === 'denied')).toBe(true);
  });

  it('readOnly: true impede escrita mesmo com política auto', async () => {
    const { listarObras, criarMedicao } = makeTools();
    const mcp = createMcpServer<Ctx>({
      name: 'obras-leitura',
      capabilities: [listarObras, criarMedicao],
      readOnly: true,
      policies: [{ match: { channel: 'mcp', kind: 'create' }, mode: 'auto' }],
    });

    expect((await mcp.listTools(ana)).map((t) => t.name)).toEqual(['obras_listar']);
    const denied = await mcp.callTool({ name: 'medicoes_criar', arguments: { obraId: 'o1', valor: 100 }, ctx: ana });
    expect(denied.isError).toBe(true);
  });

  it('modo catalog expõe apenas buscar_capacidades e executar_capacidade com a mesma governança', async () => {
    const { listarObras, excluirObra } = makeTools();
    const mcp = createMcpServer<Ctx>({
      name: 'obras-catalogo',
      capabilities: [listarObras, excluirObra],
      mode: 'catalog',
    });

    const tools = await mcp.listTools(ana);
    expect(tools.map((t) => t.name)).toEqual(['buscar_capacidades', 'executar_capacidade']);

    const search = await mcp.callTool({ name: 'buscar_capacidades', arguments: { consulta: 'obras' }, ctx: ana });
    const found = JSON.parse(search.content[0]!.text) as Array<{ name: string; inputSchema: Record<string, unknown> }>;
    // Excluir obra não aparece na busca porque exige aprovação.
    expect(found.map((f) => f.name)).toEqual(['obras_listar']);
    expect(found[0]!.inputSchema).toMatchObject({ type: 'object' });

    const exec = await mcp.callTool({
      name: 'executar_capacidade',
      arguments: { capacidade: 'obras_listar', argumentos: { status: 'concluida' } },
      ctx: ana,
    });
    expect(exec.isError).toBeUndefined();
    expect(JSON.parse(exec.content[0]!.text)).toMatchObject({ tenant: 't1', obras: [{ status: 'concluida' }] });
  });

  it('expõe base de conhecimento como MCP Resources isolados por tenant e audience, e renderiza prompts', async () => {
    const knowledge = createInMemoryKnowledgeStore();
    await knowledge.save({ id: 'regra-sinapi', tenantId: 't1', title: 'Regras SINAPI', content: 'Margem interna de 18%.', audience: 'internal', tags: ['orcamento'] });
    await knowledge.save({ id: 'faq-cliente', tenantId: 't1', title: 'FAQ Cliente', content: 'Prazo padrão 30 dias.', audience: 'all', tags: [] });
    await knowledge.save({ id: 'doc-outra', tenantId: 't2', title: 'Doc T2', content: 'Segredo T2', audience: 'all', tags: [] });

    const { listarObras } = makeTools();
    const mcp = createMcpServer<Ctx>({
      name: 'obras',
      capabilities: [listarObras],
      knowledge,
      resources: { audience: (ctx) => (ctx.actor.roles?.includes('ADMIN') ? 'internal' : 'all') },
      prompts: [
        {
          name: 'resumo_obra',
          description: 'Resumo executivo',
          args: { obraId: { required: true } },
          render: ({ obraId }, ctx) => `Resumo da obra ${obraId} para ${ctx.actor.name}.`,
        },
      ],
    });

    const listAdmin = await mcp.handle({ ctx: ana, body: { jsonrpc: '2.0', id: 1, method: 'resources/list' } });
    expect((listAdmin.body as { result: { resources: Array<{ uri: string }> } }).result.resources.map((r) => r.uri)).toEqual([
      'dolfinhos://knowledge/faq-cliente',
      'dolfinhos://knowledge/regra-sinapi',
    ]);

    const readInternal = await mcp.handle({
      ctx: ana,
      body: { jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: 'dolfinhos://knowledge/regra-sinapi' } },
    });
    expect((readInternal.body as { result: { contents: Array<{ text: string }> } }).result.contents[0]!.text).toContain('Margem interna de 18%.');

    // Tenant t2 não acessa documento de t1.
    const crossTenant = await mcp.handle({
      ctx: bia,
      body: { jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'dolfinhos://knowledge/regra-sinapi' } },
    });
    expect((crossTenant.body as { error: { code: number } }).error.code).toBe(-32002);

    const promptRes = await mcp.handle({
      ctx: ana,
      body: { jsonrpc: '2.0', id: 4, method: 'prompts/get', params: { name: 'resumo_obra', arguments: { obraId: 'o1' } } },
    });
    expect(promptRes.body).toMatchObject({
      result: {
        messages: [{ role: 'user', content: { type: 'text', text: 'Resumo da obra o1 para Ana.' } }],
      },
    });
  });

  it('funciona no createDolfinhos em modo só-MCP (sem pod e sem memory) com settings/audit/capabilities', async () => {
    const settings = createInMemorySettingsStore();
    const audit = createInMemoryAuditStore();
    const { listarObras } = makeTools();

    const dolfinhos = createDolfinhos<Ctx>({
      capabilities: [listarObras],
      settings,
      audit,
      mcp: { name: 'obras-mcp-only', readOnly: true },
    });

    expect(dolfinhos.mcp).toBeDefined();
    expect(dolfinhos.capabilities().map((c) => c.name)).toEqual(['obras_listar']);
    const result = await dolfinhos.mcp!.callTool({ name: 'obras_listar', ctx: ana });
    expect(result.isError).toBeUndefined();
    expect((await dolfinhos.audit.list({ tenantId: 't1' })).length).toBe(1);
  });
});

describe('adaptadores HTTP MCP (Fetch e Node)', () => {
  let close: (() => void) | undefined;
  afterEach(() => close?.());

  it('toFetchMcpHandler trata 401 com OAuth metadata, 405, 403 de Origin e JSON-RPC', async () => {
    const { listarObras } = makeTools();
    const mcp = createMcpServer<Ctx>({
      name: 'obras',
      capabilities: [listarObras],
      allowedOrigins: ['https://claude.ai'],
      oauth: {
        resource: 'https://api.obras.com/dolfinhos/mcp',
        authorizationServers: ['https://auth.obras.com'],
        scopesSupported: ['obras:read'],
      },
    });

    expect(mcp.oauthMetadata()).toEqual({
      resource: 'https://api.obras.com/dolfinhos/mcp',
      authorization_servers: ['https://auth.obras.com'],
      bearer_methods_supported: ['header'],
      scopes_supported: ['obras:read'],
    });

    const handler = toFetchMcpHandler(mcp, {
      getContext: (req) => (req.headers.get('authorization') === 'Bearer ok' ? ana : null),
    });

    const unauth = await handler(new Request('http://x/dolfinhos/mcp', { method: 'POST', body: '{}' }));
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('www-authenticate')).toContain('resource_metadata="https://api.obras.com/dolfinhos/mcp/.well-known/oauth-protected-resource"');

    const getMethod = await handler(new Request('http://x/dolfinhos/mcp', { method: 'GET' }));
    expect(getMethod.status).toBe(405);
    expect(getMethod.headers.get('allow')).toBe('POST');

    const badOrigin = await handler(
      new Request('http://x/dolfinhos/mcp', {
        method: 'POST',
        headers: { authorization: 'Bearer ok', origin: 'https://evil.example', 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }),
    );
    expect(badOrigin.status).toBe(403);

    const ok = await handler(
      new Request('http://x/dolfinhos/mcp', {
        method: 'POST',
        headers: { authorization: 'Bearer ok', origin: 'https://claude.ai', 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
    );
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ result: { tools: [{ name: 'obras_listar' }] } });
  });

  it('toNodeMcpHandler serve MCP por um servidor http real', async () => {
    const { listarObras } = makeTools();
    const onError = vi.fn();
    const mcp = createMcpServer<Ctx>({ name: 'obras', capabilities: [listarObras] });
    const server = createServer(
      toNodeMcpHandler(mcp, {
        getContext: (req) => (req.headers.authorization === 'Bearer ok' ? ana : null),
        onError,
      }),
    );
    await new Promise<void>((resolve) => server.listen(0, resolve));
    close = () => server.close();
    const { port } = server.address() as AddressInfo;

    const res = await fetch(`http://127.0.0.1:${port}/dolfinhos/mcp`, {
      method: 'POST',
      headers: { authorization: 'Bearer ok', 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'obras_listar', arguments: {} } }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { result: { content: Array<{ text: string }> } };
    expect(JSON.parse(json.result.content[0]!.text)).toMatchObject({ tenant: 't1', obras: [{ nome: 'Torre Sul' }] });
    expect(onError).not.toHaveBeenCalled();
  });
});
