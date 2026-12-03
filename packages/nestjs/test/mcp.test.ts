import 'reflect-metadata';
import { createInMemoryAuditStore, createInMemoryKnowledgeStore, createInMemorySettingsStore } from '@dolfinhos/core';
import { Body, type CanActivate, Controller, Delete, Get, type ExecutionContext, Injectable, Module, Param, Post, Query, Req, UnauthorizedException } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AiCapability, DolfinhosModule, type DolfinhosModuleOptions } from '../src/index.js';

const obras = new Map<string, { id: string; nome: string; orcamento: number; createdBy: string }>([
  ['o1', { id: 'o1', nome: 'Residencial Atlântico', orcamento: 1_500_000_00, createdBy: 'seed' }],
]);
const obraSchema = z.object({ nome: z.string().min(1), orcamento: z.number().positive() });

@Injectable()
class TokenAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const header = req.headers.authorization as string | undefined;
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedException();
    const [id, role] = header.slice(7).split(':');
    req.user = { id, role, tenantId: 't1' };
    return true;
  }
}

@Controller('obras')
class ObrasController {
  @Get()
  @AiCapability({ title: 'Listar obras', description: 'Lista obras cadastradas no sistema.' })
  list(@Query('q') q?: string) {
    return [...obras.values()].filter((o) => !q || o.nome.toLowerCase().includes(q.toLowerCase()));
  }

  @Get(':id')
  get(@Param('id', { schema: z.string().min(1) }) id: string) {
    return obras.get(id) ?? null;
  }

  @Post()
  create(@Body({ schema: obraSchema }) body: z.infer<typeof obraSchema>, @Req() req: { user: { id: string } }) {
    const obra = { id: `o${obras.size + 1}`, ...body, createdBy: req.user.id };
    obras.set(obra.id, obra);
    return obra;
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    obras.delete(id);
    return { ok: true };
  }
}

type Ctx = { actor: { type: 'user'; id: string; tenantId: string; roles: string[] }; tenantId: string; userId: string };

const settings = createInMemorySettingsStore();
const audit = createInMemoryAuditStore();
const knowledge = createInMemoryKnowledgeStore();

const options: DolfinhosModuleOptions<Ctx> = {
  context: (req: { user?: { id: string; role: string; tenantId: string } }) =>
    req.user ? { actor: { type: 'user', id: req.user.id, tenantId: req.user.tenantId, roles: [req.user.role] }, tenantId: req.user.tenantId, userId: req.user.id } : null,
  // Modo só-MCP: sem `pod` e sem `memory` (nenhuma chave de LLM no servidor).
  mcp: {
    name: 'sistema-de-obras',
    readOnly: true,
    instructions: 'Valores estão em centavos.',
    prompts: [
      {
        name: 'analise_obra',
        description: 'Analisa uma obra pelo id',
        args: { id: { required: true } },
        render: ({ id }) => `Consulte a obra ${id} e gere uma análise de orçamento.`,
      },
    ],
  },
  settings,
  audit,
  knowledge,
  canManage: (ctx) => ctx.actor.roles.includes('ADMIN'),
  capabilitiesFile: false,
};

@Module({
  imports: [DolfinhosModule.forRoot(options)],
  controllers: [ObrasController],
  providers: [{ provide: APP_GUARD, useClass: TokenAuthGuard }],
})
class ObrasAppModule {}

let app: INestApplication;
let base: string;

async function rpc(body: unknown, token = 'ana:ADMIN') {
  const res = await fetch(`${base}/dolfinhos/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: res.status === 202 ? null : await res.json() };
}

beforeAll(async () => {
  await settings.set('t1', { rules: [], instructions: 'Sempre destaque obras acima de R$ 1 milhão.' });
  await knowledge.save({ id: 'guia-medicao', tenantId: 't1', title: 'Guia de Medição', content: 'Medições fecham dia 25.', audience: 'internal', tags: ['obras'] });
  app = await NestFactory.create(ObrasAppModule, { logger: false });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  options.apiUrl = base;
});

afterAll(() => app?.close());

describe('@dolfinhos/nestjs MCP (modo só-MCP)', () => {
  it('expõe /dolfinhos/mcp com rotas descobertas, preferências da empresa, resources e auditoria', async () => {
    const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
    expect(init.status).toBe(200);
    expect(init.json.result.serverInfo.name).toBe('sistema-de-obras');
    expect(init.json.result.instructions).toContain('Valores estão em centavos.');
    expect(init.json.result.instructions).toContain('Sempre destaque obras acima de R$ 1 milhão.');

    // readOnly: true expõe só rotas GET (obras_list e obras_get).
    const listed = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(listed.json.result.tools.map((t: { name: string }) => t.name)).toEqual(['obras_list', 'obras_get']);

    // Executa a rota real da aplicação NestJS com o token do usuário.
    const called = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'obras_list', arguments: { q: 'atlântico' } } });
    expect(called.status).toBe(200);
    expect(called.json.result.isError).toBeUndefined();
    expect(JSON.parse(called.json.result.content[0].text)).toEqual([{ id: 'o1', nome: 'Residencial Atlântico', orcamento: 1_500_000_00, createdBy: 'seed' }]);

    // Escrita bloqueada em readOnly.
    const blocked = await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'obras_create', arguments: { dados: { nome: 'Nova', orcamento: 100 } } } });
    expect(blocked.json.result.isError).toBe(true);

    // Base de conhecimento aparece como MCP Resource.
    const resources = await rpc({ jsonrpc: '2.0', id: 5, method: 'resources/list' });
    expect(resources.json.result.resources).toMatchObject([{ uri: 'dolfinhos://knowledge/guia-medicao', name: 'Guia de Medição' }]);

    // Auditoria e rotas de administração (Studio) continuam funcionando sem `pod`.
    const auditRes = await fetch(`${base}/dolfinhos/audit`, { headers: { authorization: 'Bearer ana:ADMIN' } });
    expect(auditRes.status).toBe(200);
    const records = (await auditRes.json()) as Array<{ channel: string; capability: string }>;
    expect(records.some((r) => r.channel === 'mcp' && r.capability === 'obras_list')).toBe(true);

    // GET /dolfinhos/mcp responde 405; POST /dolfinhos (chat) responde 404 sem pod.
    const mcpGet = await fetch(`${base}/dolfinhos/mcp`, { headers: { authorization: 'Bearer ana:ADMIN' } });
    expect(mcpGet.status).toBe(405);
    const chatRes = await fetch(`${base}/dolfinhos`, {
      method: 'POST',
      headers: { authorization: 'Bearer ana:ADMIN', 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'oi' }),
    });
    expect(chatRes.status).toBe(404);
  });
});
