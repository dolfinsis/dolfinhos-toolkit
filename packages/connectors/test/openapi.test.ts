import { describe, expect, it } from 'vitest';
import { openApiTools } from '../src/index.js';

const spec = {
  openapi: '3.0.3',
  info: { title: 'Financeiro' },
  servers: [{ url: 'https://api.financeiro.test/v1/' }],
  components: {
    schemas: {
      Conta: {
        type: 'object',
        required: ['descricao', 'valor'],
        properties: { descricao: { type: 'string' }, valor: { type: 'number' }, status: { type: 'string', enum: ['aberta', 'paga'] } },
      },
    },
    parameters: { Id: { name: 'id', in: 'path', required: true, schema: { type: 'string' } } },
  },
  paths: {
    '/contas': {
      get: { operationId: 'listarContas', summary: 'Lista contas a pagar', tags: ['contas'], parameters: [{ name: 'status', in: 'query', schema: { type: 'string' } }] },
      post: { operationId: 'criarConta', summary: 'Cria conta', requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/Conta' } } } } },
    },
    '/contas/{id}': {
      parameters: [{ $ref: '#/components/parameters/Id' }],
      delete: { operationId: 'excluirConta', summary: 'Exclui conta' },
      patch: { summary: 'Atualiza conta', requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Conta' } } } } },
    },
  },
};

const meta = { agentId: 'a', toolCallId: '1', screen: {} };

describe('openApiTools', () => {
  it('cada operação vira capacidade, com o tipo vindo do verbo', () => {
    const tools = openApiTools({ spec, prefix: 'fin_', tags: ['financeiro'] });
    expect(tools.map((t) => [t.name, t.kind])).toEqual([
      ['fin_listarContas', 'read'],
      ['fin_criarConta', 'create'],
      ['fin_patch_contas_id', 'update'],
      ['fin_excluirConta', 'delete'],
    ]);
    expect(tools[0]!.tags).toEqual(['financeiro', 'contas']);
    // O schema do corpo vem do $ref, com obrigatórios e enum.
    expect(tools[1]!.parameters.safeParse({ body: { descricao: 'Luz', valor: 100 } }).success).toBe(true);
    expect(tools[1]!.parameters.safeParse({ body: { descricao: 'Luz' } }).success).toBe(false);
    expect(tools[1]!.parameters.safeParse({ body: { descricao: 'Luz', valor: 1, status: 'outro' } }).success).toBe(false);
    expect(tools[3]!.parameters.safeParse({}).success).toBe(false);
  });

  it('monta a chamada: caminho, consulta, corpo e cabeçalhos da empresa', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const tools = openApiTools<{ tenantId: string }>({ spec, fetch: fakeFetch, headers: (ctx) => ({ authorization: `Bearer chave-${ctx.tenantId}` }) });
    const out = (await tools[0]!.execute({ status: 'aberta' }, { tenantId: 't1' }, meta)) as any;
    expect(out).toMatchObject({ conteudo: { ok: true } });
    expect(out.aviso).toMatch(/Financeiro/);
    expect(calls[0]!.url).toBe('https://api.financeiro.test/v1/contas?status=aberta');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer chave-t1');
    await tools[3]!.execute({ id: 'a/b' }, { tenantId: 't1' }, meta);
    expect(calls[1]!.url).toBe('https://api.financeiro.test/v1/contas/a%2Fb');
    expect(calls[1]!.init.method).toBe('DELETE');
    await tools[1]!.execute({ body: { descricao: 'Luz', valor: 100 } }, { tenantId: 't1' }, meta);
    expect(JSON.parse(String(calls[2]!.init.body))).toEqual({ descricao: 'Luz', valor: 100 });
  });

  it('erro da API vira erro da ferramenta, sem vazar a chave', async () => {
    const fakeFetch = (async () => new Response('token=abcdef1234567890 inválido', { status: 401 })) as unknown as typeof fetch;
    const [listar] = openApiTools({ spec, fetch: fakeFetch, include: (op) => op.method === 'get' });
    await expect(listar!.execute({}, {}, meta)).rejects.toThrow(/401.*\[chave oculta\]/);
  });

  it('exige endereço absoluto', () => {
    expect(() => openApiTools({ spec: { ...spec, servers: [{ url: '/v1' }] } })).toThrow(/baseUrl/);
  });
});
