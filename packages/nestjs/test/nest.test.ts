import 'reflect-metadata';
import { createModelRouter, createInMemoryCatalogStore, createInMemoryOperatorStore, createInMemoryAdapter, createInMemoryAuditStore, createInMemoryCredentialStore, createInMemoryFactStore,
  createInMemoryMemoryItemStore,
  createInMemoryTaskStore,
  createInMemoryJobQueue, createInMemoryKnowledgeStore, createInMemorySettingsStore, createPod, createSSEParser, type DolfinhosEvent } from '@dolfinhos/core';
import { Body, type CanActivate, Controller, Delete, Get, type ExecutionContext, Injectable, Module, Param, Patch, Post, Query, Req, SetMetadata, Sse, UnauthorizedException } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { of } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { scriptedModel } from '../../core/test/helpers.js';
import { AiCapability, AiIgnore, DolfinhosModule, DolfinhosService, type DolfinhosModuleOptions } from '../src/index.js';

// --- uma aplicação de exemplo ----------------------------------------------------

const Public = () => SetMetadata('isPublic', true);
const items = new Map<string, { id: string; name: string; archived: boolean; createdBy: string }>([['i1', { id: 'i1', name: 'Mesa', archived: false, createdBy: 'seed' }]]);
const itemSchema = z.object({ name: z.string().trim().min(1).max(50), quando: z.coerce.date().optional() });

@Injectable()
class HeaderAuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}
  canActivate(context: ExecutionContext) {
    if (this.reflector.getAllAndOverride('isPublic', [context.getHandler(), context.getClass()])) return true;
    const req = context.switchToHttp().getRequest();
    const header = req.headers.authorization as string | undefined;
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedException();
    const [id, role] = header.slice(7).split(':');
    req.user = { id, role, tenantId: 't1' };
    return true;
  }
}

@Controller('items')
class ItemsController {
  @Get()
  list(@Query('q') q?: string) {
    return [...items.values()].filter((i) => !q || i.name.includes(q));
  }

  @Get(':id')
  get(@Param('id', { schema: z.string().min(1) }) id: string) {
    return items.get(id);
  }

  @Post()
  create(@Body({ schema: itemSchema }) body: z.infer<typeof itemSchema>, @Req() req: { user: { id: string } }) {
    const item = { id: `i${items.size + 1}`, name: body.name, archived: false, createdBy: req.user.id };
    items.set(item.id, item);
    return item;
  }

  @Patch(':id')
  @AiCapability({ title: 'Renomear item', description: 'Muda o nome de um item.' })
  rename(@Param('id') id: string, @Body({ schema: itemSchema }) body: z.infer<typeof itemSchema>) {
    items.get(id)!.name = body.name;
    return items.get(id);
  }

  @Post(':id/archive')
  archive(@Param('id') id: string) {
    items.get(id)!.archived = true;
    return items.get(id);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    items.delete(id);
  }

  @Get('public/health')
  @Public()
  health() {
    return 'ok';
  }

  @Get('internal/secret')
  @AiIgnore()
  secret() {
    return 'segredo';
  }

  @Sse('stream')
  stream() {
    return of({ data: 'x' });
  }
}

const credentialStore = createInMemoryCredentialStore();
const settingsStore = createInMemorySettingsStore();

type Ctx = { actor: { type: 'user'; id: string; tenantId: string; roles: string[] }; tenantId: string; userId: string };

const steps: Parameters<typeof scriptedModel>[0] = [];
const options: DolfinhosModuleOptions<Ctx> = {
  context: (req: { user?: { id: string; role: string; tenantId: string } }) =>
    req.user ? { actor: { type: 'user', id: req.user.id, tenantId: req.user.tenantId, roles: [req.user.role] }, tenantId: req.user.tenantId, userId: req.user.id } : null,
  pod: ({ capabilities }) =>
    createPod({ name: 'app', entryAgentId: 'a', capabilities, agents: [{ id: 'a', name: 'Assistente', model: scriptedModel(steps), systemPrompt: 's', capabilities: { kinds: ['read', 'create', 'update', 'delete', 'action'] } }] }),
  memory: createInMemoryAdapter(),
  settings: settingsStore,
  audit: createInMemoryAuditStore(),
  knowledge: createInMemoryKnowledgeStore(),
  facts: createInMemoryFactStore(),
  memoryItems: createInMemoryMemoryItemStore(),
  board: createInMemoryTaskStore(),
  queue: createInMemoryJobQueue(),
  worker: { pollMs: 20 },
  operators: createInMemoryOperatorStore(),
  catalog: createInMemoryCatalogStore(),
  credentials: { store: credentialStore, providers: { deepseek: { label: 'DeepSeek', validate: async (v) => (v.endsWith('ok') ? true : 'Chave recusada pelo provedor.') } } },
  models: createModelRouter({
    providers: { deepseek: { label: 'DeepSeek', model: () => scriptedModel([]), listModels: async () => [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }] } },
    roles: { assistente: { label: 'Assistente' } },
    credentials: credentialStore,
    settings: settingsStore,
  }),
  canManage: (ctx) => ctx.actor.roles.includes('ADMIN'),
  capabilitiesFile: false,
  overrides: { items_remove: { title: 'Excluir item', risk: 'high' } },
  // O bot age como um usuário técnico, com credenciais próprias.
  serviceContext: ({ tenantId, actor }) =>
    ({ actor: { ...actor, tenantId }, tenantId, credentials: { authorization: 'Bearer assistente:AGENT' } }) as unknown as Ctx,
};

// Um nome que colidiria com o prefixo das transferências não pode derrubar a aplicação.
@Controller('transfer')
class TransferController {
  @Post(':id')
  toAccount(@Param('id') id: string) {
    return { id };
  }
}

@Module({ imports: [DolfinhosModule.forRoot(options)], controllers: [ItemsController, TransferController], providers: [{ provide: APP_GUARD, useClass: HeaderAuthGuard }] })
class AppModule {}

// --- testes ----------------------------------------------------------------------

let app: INestApplication;
let base: string;

async function post(path: string, body: unknown, user = 'ana:ADMIN') {
  const res = await fetch(base + path, { method: 'POST', headers: { authorization: `Bearer ${user}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.headers.get('content-type')?.includes('event-stream')) return { status: res.status, events: [] as DolfinhosEvent[], json: await res.json() };
  const events: DolfinhosEvent[] = [];
  const parser = createSSEParser((e) => events.push(e));
  parser.feed(await res.text());
  parser.end();
  return { status: res.status, events, json: null };
}

beforeAll(async () => {
  app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  options.apiUrl = base;
});
afterAll(() => app?.close());

describe('descoberta', () => {
  it('transforma as rotas autenticadas em capacidades, com tipo, área e schemas', () => {
    const caps = app.get(DolfinhosService).capabilities;
    expect(caps.map((c) => [c.name, c.tool.kind, `${c.route.method} ${c.route.path}`])).toEqual([
      ['items_list', 'read', 'GET /items'],
      ['items_get', 'read', 'GET /items/:id'],
      ['items_create', 'create', 'POST /items'],
      ['items_rename', 'update', 'PATCH /items/:id'],
      ['items_archive', 'action', 'POST /items/:id/archive'],
      ['items_remove', 'delete', 'DELETE /items/:id'],
      ['op_transfer_to_account', 'action', 'POST /transfer/:id'],
    ]); // sem a pública, a ignorada, o SSE nem as rotas do próprio Dolfinhos
    const byName = Object.fromEntries(caps.map((c) => [c.name, c.tool]));
    expect(byName.items_rename).toMatchObject({ title: 'Renomear item', description: 'Muda o nome de um item.', tags: ['items'], entity: 'items' });
    expect(byName.items_remove).toMatchObject({ title: 'Excluir item', risk: 'high' });
    expect(Object.keys((byName.items_create!.parameters as z.ZodObject).shape)).toEqual(['dados']);
    expect(Object.keys((byName.items_list!.parameters as z.ZodObject).shape)).toEqual(['q']);
  });
});

describe('painel e API', () => {
  it('cria pelo chat: pede aprovação e executa como o usuário que aprovou', async () => {
    steps.push({ toolCalls: [{ name: 'items_create', input: { dados: { name: 'Cadeira' } } }] }, { text: 'Criei.' });
    const first = await post('/dolfinhos', { message: 'crie uma cadeira' });
    expect(first.events.map((e) => e.type)).toEqual(['run.started', 'agent.active', 'tool.approval_required', 'run.completed']);
    const approval = first.events[2] as Extract<DolfinhosEvent, { type: 'tool.approval_required' }>;
    expect(approval.summary).toBe('Create — name: Cadeira');
    const sessionId = (first.events[0] as { sessionId: string }).sessionId;

    const second = await post('/dolfinhos', { sessionId, approval: { executionId: approval.executionId, approved: true } });
    expect(second.events.find((e) => e.type === 'tool.result')).toMatchObject({ status: 'success', output: { name: 'Cadeira', createdBy: 'ana' } });
  });

  it('ação sobre um registro mostra o nome dele no pedido de aprovação', async () => {
    steps.push({ toolCalls: [{ name: 'items_archive', input: { id: 'i1' } }] });
    const run = await post('/dolfinhos', { message: 'arquive a mesa' });
    expect(run.events.find((e) => e.type === 'tool.approval_required')).toMatchObject({ summary: 'Archive "Mesa"', kind: expect.any(String), target: 'items:i1' });
  });

  it('o serviço é injetável e roda tarefas pelo backend', async () => {
    steps.push({ toolCalls: [{ name: 'items_list', input: { q: 'Cad' } }] }, { text: 'Achei a cadeira.' });
    const service = app.get(DolfinhosService);
    const result = await service.client.task({
      ctx: { actor: { type: 'user', id: 'ana', tenantId: 't1', roles: ['ADMIN'] }, tenantId: 't1', userId: 'ana', credentials: { authorization: 'Bearer ana:ADMIN' } },
      instruction: 'procure cadeiras',
    });
    expect(result).toMatchObject({ status: 'completed', text: 'Achei a cadeira.' });
    expect(result.events.find((e) => e.type === 'tool.result')).toMatchObject({ output: [{ name: 'Cadeira' }] });
  });

  it('".." num parâmetro de caminho é recusado antes de qualquer chamada', async () => {
    steps.push({ toolCalls: [{ name: 'items_archive', input: { id: '..' } }] }, { text: 'Não deu.' });
    const run = await post('/dolfinhos', { message: 'arquive' });
    expect(run.events.map((e) => e.type)).not.toContain('tool.approval_required');
    expect(run.events.find((e) => e.type === 'tool.result')).toMatchObject({ status: 'error' });
    expect(JSON.stringify(run.events.find((e) => e.type === 'tool.result'))).toContain('Parâmetros inválidos');
  });

  it('sem login responde 401', async () => {
    const res = await fetch(base + '/dolfinhos', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(401);
  });
});

describe('Studio', () => {
  it('a página passa pelo guard global sem login e aponta para as rotas do módulo', async () => {
    const page = await fetch(`${base}/dolfinhos/studio`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const html = await page.text();
    expect(html).toContain('data-endpoint="/dolfinhos"');
    expect(html).toContain('src="/dolfinhos/studio/assets/studio.js"');
    const js = await fetch(`${base}/dolfinhos/studio/assets/studio.js`);
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toContain('javascript');
    expect((await fetch(`${base}/dolfinhos/studio/assets/outro.js`)).status).toBe(404); // só os dois arquivos da página
    // Os dados continuam exigindo login.
    expect((await fetch(`${base}/dolfinhos/settings`)).status).toBe(401);
  });
});

describe('administração', () => {
  it('caixa de aprovações: o bot pede, quem administra decide, e a ação roda como o bot', async () => {
    const service = app.get(DolfinhosService);
    steps.push({ toolCalls: [{ name: 'items_create', input: { dados: { name: 'Banco' } } }] }, { text: 'Cadastrei o banco.' });
    const botCtx = { actor: { type: 'service', id: 'assistente', tenantId: 't1' }, tenantId: 't1', channel: 'bot', credentials: { authorization: 'Bearer assistente:AGENT' } };
    const asked = await service.client.chat({ ctx: botCtx, message: 'quero um banco', sessionKey: 'bot:c1:m1', meta: { contato: 'Zé' } });
    expect(asked.status).toBe('awaiting_approval');

    const get = (user: string) => fetch(base + '/dolfinhos/approvals', { headers: { authorization: `Bearer ${user}` } });
    expect((await get('bia:AGENT')).status).toBe(403);
    const list = await (await get('ana:ADMIN')).json();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ sessionId: 'bot:c1:m1', channel: 'bot', meta: { contato: 'Zé' }, pendingApproval: { toolName: 'items_create' } });

    const bad = await post('/dolfinhos/approvals/bot:c1:m1', { executionId: 'x', approved: true });
    expect(bad.status).toBe(404);
    const decided = await post('/dolfinhos/approvals/bot:c1:m1', { executionId: list[0].pendingApproval.executionId, approved: true });
    expect(decided.status).toBe(200);
    expect(decided.json).toMatchObject({ status: 'completed', text: 'Cadastrei o banco.' });
    expect([...items.values()].find((i) => i.name === 'Banco')).toMatchObject({ createdBy: 'assistente' });
    const audit = await (await fetch(base + '/dolfinhos/audit?sessionId=bot:c1:m1', { headers: { authorization: 'Bearer ana:ADMIN' } })).json();
    expect(audit[0]).toMatchObject({ capability: 'items_create', decision: 'approved', decidedBy: { id: 'ana' } });
  });

  it('operadores: todos veem os ativos, só quem administra cria e edita', async () => {
    const get = (user: string) => fetch(base + '/dolfinhos/operators', { headers: { authorization: `Bearer ${user}` } });
    const created = await post('/dolfinhos/operators', { name: 'Cobrança', role: 'Financeiro', status: 'proposed', capabilities: [{ tags: ['financeiro'] }] });
    expect(created.status).toBe(200);
    expect(created.json).toMatchObject({ id: 'cobranca', status: 'proposed', createdBy: { id: 'ana' } });
    expect((await (await get('ana:ADMIN')).json()).map((o: { id: string }) => o.id)).toEqual(['chefe', 'cobranca']);
    expect((await (await get('bia:AGENT')).json()).map((o: { id: string }) => o.id)).toEqual(['chefe']);
    expect((await fetch(base + '/dolfinhos/operators', { method: 'POST', headers: { authorization: 'Bearer bia:AGENT', 'content-type': 'application/json' }, body: '{}' })).status).toBe(403);
    expect((await post('/dolfinhos/operators', { name: '' })).status).toBe(400);
    expect((await post('/dolfinhos/operators', { id: 'cobranca', version: 1, name: 'Cobrança', role: 'Financeiro', status: 'active' })).json).toMatchObject({ status: 'active', version: 2 });
    expect((await post('/dolfinhos/operators', { id: 'cobranca', version: 1, name: 'x', role: 'y' })).status).toBe(409);

    expect((await fetch(base + '/dolfinhos/operators/stats', { headers: { authorization: 'Bearer bia:AGENT' } })).status).toBe(403);
    expect((await fetch(base + '/dolfinhos/operators/stats?from=ontem', { headers: { authorization: 'Bearer ana:ADMIN' } })).status).toBe(400);
    const stats = await (await fetch(base + '/dolfinhos/operators/stats', { headers: { authorization: 'Bearer ana:ADMIN' } })).json();
    expect((await fetch(base + '/dolfinhos/reports', { headers: { authorization: 'Bearer bia:AGENT' } })).status).toBe(403);
    expect(await (await fetch(base + '/dolfinhos/reports?schedule=vendas&limit=5', { headers: { authorization: 'Bearer ana:ADMIN' } })).json()).toEqual([]);
    expect(stats.operators.find((o: { operatorId: string }) => o.operatorId === 'cobranca')).toMatchObject({ actions: 0, tasksDone: 0, avgTaskMs: null, usage: { cost: 0 } });

    expect((await fetch(base + '/dolfinhos/evals/run', { method: 'POST', headers: { authorization: 'Bearer bia:AGENT', 'content-type': 'application/json' }, body: '{}' })).status).toBe(403);
    expect((await post('/dolfinhos/evals/run', { version: 9 })).status).toBe(400);
    expect((await fetch(base + '/dolfinhos/rules/check', { method: 'POST', headers: { authorization: 'Bearer bia:AGENT', 'content-type': 'application/json' }, body: '{"cases":[]}' })).status).toBe(403);
    expect((await post('/dolfinhos/rules/check', {})).status).toBe(400);
    expect((await post('/dolfinhos/rules/check', { cases: [{ capability: 'nao_existe' }] })).json).toEqual([{ outcome: 'missing' }]);
    expect((await post('/dolfinhos/evals/record', {})).status).toBe(400);
    expect((await post('/dolfinhos/evals/record', { sessionId: 'nao-existe' })).status).toBe(404);
    expect((await fetch(base + '/dolfinhos/capabilities/changes', { headers: { authorization: 'Bearer bia:AGENT' } })).status).toBe(403);
    // Primeira subida: só a foto, nenhuma mudança ainda.
    expect(await (await fetch(base + '/dolfinhos/capabilities/changes', { headers: { authorization: 'Bearer ana:ADMIN' } })).json()).toEqual({ history: [], operators: [] });
    const evalCase = { version: 1, name: 'oi', recordedAt: '2026-12-01T00:00:00.000Z', messages: ['oi'], steps: [{ text: 'Olá!', toolCalls: [] }], results: {}, expected: [] };
    expect((await post('/dolfinhos/evals/run', evalCase)).json).toMatchObject({ name: 'oi', passed: true, differences: [] });
  });

  it('base de conhecimento só para quem administra; cada pessoa vê e apaga a própria memória', async () => {
    const get = (path: string, user = 'ana:ADMIN') => fetch(base + path, { headers: { authorization: `Bearer ${user}` } });
    const del = (path: string, user = 'ana:ADMIN') => fetch(base + path, { method: 'DELETE', headers: { authorization: `Bearer ${user}` } });
    expect((await get('/dolfinhos/knowledge', 'bia:AGENT')).status).toBe(403);
    const saved = await post('/dolfinhos/knowledge', { title: 'Política de Trocas', content: 'Trocas em até 7 dias.', audience: 'all' });
    expect(saved.status).toBe(200);
    expect(saved.json.id).toMatch(/^politica-de-trocas-/);
    expect((await post('/dolfinhos/knowledge', { title: '', content: 'x' })).status).toBe(400);
    const hits = await (await get('/dolfinhos/knowledge/search?q=prazo%20de%20troca&audience=all')).json();
    expect(hits[0]).toMatchObject({ title: 'Política de Trocas' });

    const facts = options.facts!;
    const mine = await facts.add({ tenantId: 't1', subject: { type: 'user', id: 'bia' }, text: 'Prefere respostas em tabela', createdBy: null });
    const contact = await facts.add({ tenantId: 't1', subject: { type: 'contact', id: 'c1', label: 'Zé' }, text: 'Cliente VIP', createdBy: null });
    expect((await (await get('/dolfinhos/facts?type=user&id=bia', 'bia:AGENT')).json())[0]).toMatchObject({ text: 'Prefere respostas em tabela' });
    expect((await get('/dolfinhos/facts?type=contact&id=c1', 'bia:AGENT')).status).toBe(403);
    expect((await get('/dolfinhos/facts', 'bia:AGENT')).status).toBe(403);
    expect((await (await get('/dolfinhos/facts')).json()).map((s: { id: string }) => s.id).sort()).toEqual(['bia', 'c1']);
    expect((await del(`/dolfinhos/facts/${contact.id}`, 'bia:AGENT')).status).toBe(403);
    expect((await del(`/dolfinhos/facts/${mine.id}`, 'bia:AGENT')).status).toBe(200);
    expect((await del(`/dolfinhos/facts/${mine.id}`, 'bia:AGENT')).status).toBe(404);

    // Agenda: grava pelas configurações e mostra o próximo horário.
    const put0 = (body: unknown, user = 'ana:ADMIN') => fetch(base + '/dolfinhos/settings', { method: 'PUT', headers: { authorization: `Bearer ${user}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect((await put0({ rules: [], schedules: [{ id: 'resumo', cron: '0 8 * * 1-5', instruction: 'Resuma os chamados abertos.' }] })).status).toBe(200);
    expect((await put0({ rules: [], schedules: [{ id: 'resumo', cron: 'todo dia', instruction: 'Resuma os chamados abertos.' }] })).status).toBe(400);
    expect((await get('/dolfinhos/schedules', 'bia:AGENT')).status).toBe(403);
    const upcoming = await (await get('/dolfinhos/schedules')).json();
    expect(upcoming).toEqual([{ id: 'resumo', nextRunAt: expect.stringMatching(/T11:00:00.000Z$/) }]);
    expect(await options.queue!.list({ type: 'schedule' })).toMatchObject([{ runAt: upcoming[0].nextRunAt }]);
    await put0({ rules: [] });

    // Memória de processos: quem administra revisa; cada pessoa vê e apaga só o que vale para ela.
    expect((await get('/dolfinhos/memory-items', 'bia:AGENT')).status).toBe(403);
    expect((await post('/dolfinhos/memory-items', { kind: 'restriction', title: 'Boleto', text: 'Nunca por WhatsApp' }, 'bia:AGENT')).status).toBe(403);
    expect((await post('/dolfinhos/memory-items', { kind: 'restriction', title: 'Boleto', text: 'Nunca por WhatsApp', deny: {} })).status).toBe(400);
    const rule = await post('/dolfinhos/memory-items', { kind: 'restriction', title: 'Boleto', text: 'Nunca enviar boleto por WhatsApp', status: 'proposed' });
    expect(rule.json).toMatchObject({ status: 'proposed', createdBy: { id: 'ana' } });
    expect((await post('/dolfinhos/memory-items', { ...rule.json, status: 'active' })).json).toMatchObject({ id: rule.json.id, status: 'active' });
    const pref = await post('/dolfinhos/memory-items', { kind: 'preference', scope: { type: 'user', id: 'bia' }, title: 'Resumo', text: 'Resumo em tópicos' });
    expect((await (await get('/dolfinhos/memory-items?mine=1', 'bia:AGENT')).json()).map((i: { title: string }) => i.title)).toEqual(['Resumo']);
    expect((await (await get('/dolfinhos/memory-items?kind=restriction')).json()).map((i: { title: string }) => i.title)).toEqual(['Boleto']);
    expect((await del(`/dolfinhos/memory-items/${rule.json.id}`, 'bia:AGENT')).status).toBe(403);
    expect((await del(`/dolfinhos/memory-items/${pref.json.id}`, 'bia:AGENT')).status).toBe(200);
    expect((await del(`/dolfinhos/memory-items/${pref.json.id}`)).status).toBe(404);

    // Aviso ao vivo: a tela aberta fica sabendo que o quadro mudou, sem conteúdo.
    const live = new AbortController();
    const stream = await fetch(base + '/dolfinhos/stream', { headers: { authorization: 'Bearer bia:AGENT' }, signal: live.signal });
    expect(stream.headers.get('content-type')).toContain('text/event-stream');
    const liveReader = stream.body!.getReader();
    expect(new TextDecoder().decode((await liveReader.read()).value)).toBe(': ok\n\n');
    const liveTask = await post('/dolfinhos/board', { title: 'Aviso ao vivo' });
    expect(new TextDecoder().decode((await liveReader.read()).value)).toBe(`event: board.changed\ndata: {"task":"${liveTask.json.id}"}\n\n`);
    live.abort();
    await post('/dolfinhos/board', { id: liveTask.json.id, version: liveTask.json.version, status: 'cancelled' });
    expect((await fetch(base + '/dolfinhos/stream')).status).toBe(401);

    // Quadro: qualquer pessoa da equipe cria tarefas para pessoas e mexe nas dela; passar para operador é de quem administra.
    expect((await post('/dolfinhos/board', { title: 'Conferir caixa', assignee: { type: 'operator', id: 'financeiro' } }, 'bia:AGENT')).status).toBe(403);
    const myTask = await post('/dolfinhos/board', { title: 'Ligar para o fornecedor', assignee: { type: 'user', id: 'bia' } }, 'bia:AGENT');
    expect(myTask.json).toMatchObject({ status: 'open', createdBy: { id: 'bia' } });
    const others = await post('/dolfinhos/board', { title: 'Revisar contrato', assignee: { type: 'user', id: 'ana' } });
    expect((await post('/dolfinhos/board', { id: others.json.id, version: others.json.version, status: 'done' }, 'bia:AGENT')).status).toBe(403);
    const closed = await post('/dolfinhos/board', { id: myTask.json.id, version: myTask.json.version, status: 'done', note: 'Combinado para sexta' }, 'bia:AGENT');
    expect(closed.json).toMatchObject({ status: 'done', notes: [{ by: 'bia', text: 'Combinado para sexta' }] });
    expect((await post('/dolfinhos/board', { id: myTask.json.id, version: myTask.json.version, status: 'open' }, 'bia:AGENT')).status).toBe(409);
    expect((await (await get('/dolfinhos/board?mine=1', 'bia:AGENT')).json())).toEqual([]);
    expect((await (await get('/dolfinhos/board?status=all', 'bia:AGENT')).json()).map((t: { title: string }) => t.title).sort()).toEqual(['Aviso ao vivo', 'Ligar para o fornecedor', 'Revisar contrato']);

    const put = (path: string, body: unknown, user = 'ana:ADMIN') => fetch(base + path, { method: 'PUT', headers: { authorization: `Bearer ${user}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect((await get('/dolfinhos/credentials', 'bia:AGENT')).status).toBe(403);
    expect((await put('/dolfinhos/credentials/deepseek', { value: 'sk-chave-ok' }, 'bia:AGENT')).status).toBe(403);
    const bad = await put('/dolfinhos/credentials/deepseek', { value: 'sk-chave-ruim' });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.message).toBe('Chave recusada pelo provedor.');
    const savedKey = await put('/dolfinhos/credentials/deepseek', { value: 'sk-chave-boa-ok' });
    expect(await savedKey.json()).toMatchObject({ name: 'deepseek', last4: 'a-ok', updatedBy: 'ana' });
    const listed = await (await get('/dolfinhos/credentials')).text();
    expect(listed).toContain('"configured":true');
    expect(listed).not.toContain('sk-chave-boa');
    // Com a chave salva, a empresa escolhe o modelo da lista do provedor.
    expect((await get('/dolfinhos/models', 'bia:AGENT')).status).toBe(403);
    expect(await (await get('/dolfinhos/models/deepseek/available')).json()).toEqual([{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }]);
    expect((await put('/dolfinhos/models', { provider: 'deepseek', models: { assistente: 'gpt-9' } })).status).toBe(400);
    expect((await put('/dolfinhos/models', { provider: 'deepseek', models: { assistente: 'deepseek-v4-pro' } })).status).toBe(200);
    expect(await (await get('/dolfinhos/models')).json()).toMatchObject({ chosen: { provider: 'deepseek' }, active: { source: 'empresa', models: { assistente: 'deepseek-v4-pro' } } });
    expect((await del('/dolfinhos/models')).status).toBe(200);

    expect((await del('/dolfinhos/credentials/deepseek', 'bia:AGENT')).status).toBe(403);
    expect((await del('/dolfinhos/credentials/deepseek')).status).toBe(200);

    expect((await get('/dolfinhos/usage', 'bia:AGENT')).status).toBe(403);
    expect((await get('/dolfinhos/usage?from=ontem')).status).toBe(400);
    expect(await (await get('/dolfinhos/usage')).json()).toMatchObject({ total: { calls: 0 }, byDay: [], currency: null, budget: null });
  });

  it('configurações e auditoria só para quem administra; valida o formato', async () => {
    const put = (body: unknown, user: string) =>
      fetch(base + '/dolfinhos/settings', { method: 'PUT', headers: { authorization: `Bearer ${user}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect((await put({ rules: [] }, 'bia:AGENT')).status).toBe(403);
    expect((await put({ rules: [{ mode: 'talvez' }] }, 'ana:ADMIN')).status).toBe(400);
    const saved = await put({ rules: [{ match: { capability: 'items_create' }, mode: 'auto' }], instructions: 'Seja breve.' }, 'ana:ADMIN');
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ rules: [{ mode: 'auto' }], instructions: 'Seja breve.', updatedBy: 'ana' });

    // Com a regra da empresa, criar não pede mais aprovação.
    steps.push({ toolCalls: [{ name: 'items_create', input: { dados: { name: 'Banco' } } }] }, { text: 'Feito.' });
    const run = await post('/dolfinhos', { message: 'crie um banco' });
    expect(run.events.map((e) => e.type)).not.toContain('tool.approval_required');

    const audit = await (await fetch(base + '/dolfinhos/audit', { headers: { authorization: 'Bearer ana:ADMIN' } })).json();
    expect(audit[0]).toMatchObject({ capability: 'items_create', decision: 'auto', actor: { id: 'ana' }, channel: 'app' });
    const badLimit = await fetch(base + '/dolfinhos/audit?limit=-1', { headers: { authorization: 'Bearer ana:ADMIN' } });
    expect(badLimit.status).toBe(400);
    const caps = await (await fetch(base + '/dolfinhos/capabilities', { headers: { authorization: 'Bearer ana:ADMIN' } })).json();
    expect(caps.find((c: { name: string }) => c.name === 'items_remove')).toMatchObject({ kind: 'delete', risk: 'high', http: 'DELETE /items/:id' });
  });
});
