import 'reflect-metadata';
import { createSSEParser, type DolfinhosEvent } from '@dolfinhos/core';
import { type CanActivate, Controller, type ExecutionContext, Get, Injectable, Module, UnauthorizedException } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scriptedModel } from '../../core/test/helpers.js';
import { defineDolfinhos, DolfinhosModule } from '../src/index.js';

/** Login como o de uma aplicação comum: o guard põe o usuário em req.user. */
@Injectable()
class JwtLikeGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const header = req.headers.authorization as string | undefined;
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedException();
    const [sub, role] = header.slice(7).split(':');
    req.user = { sub, role, tenantId: 7 };
    return true;
  }
}

@Controller('clientes')
class ClientesController {
  @Get()
  list() {
    return [{ id: 1, nome: 'Ana' }];
  }
}

const model = scriptedModel([{ toolCalls: [{ name: 'clientes_list', input: {} }] }, { text: 'Você tem 1 cliente: Ana.' }]);
const warnings: string[] = [];
const originalWarn = console.warn;
console.warn = (message: unknown) => void warnings.push(String(message));

// O mesmo formato que o `dolfinhos init` escreve.
const config = defineDolfinhos({
  appName: 'crm',
  context: (req) => {
    const user = req.user;
    if (!user) return null;
    const id = String(user.id ?? user.sub);
    const tenantId = user.tenantId != null ? String(user.tenantId) : null;
    const roles: string[] = user.roles ?? (user.role ? [user.role] : []);
    return { actor: { type: 'user', id, tenantId, roles }, tenantId, userId: id };
  },
  adminRoles: ['admin'],
  model,
  capabilitiesFile: false,
  worker: false,
  globalPrefix: 'api',
});
console.warn = originalWarn;

@Module({ imports: [DolfinhosModule.forRoot(config)], controllers: [ClientesController], providers: [{ provide: APP_GUARD, useClass: JwtLikeGuard }] })
class AppModule {}

let app: INestApplication;
let base = '';
beforeAll(async () => {
  app = await NestFactory.create(AppModule, { logger: false });
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  config.apiUrl = base;
});
afterAll(() => app?.close());

describe('defineDolfinhos', () => {
  it('avisa uma vez que está em memória', () => {
    expect(warnings.filter((m) => m.includes('Modo de teste'))).toHaveLength(1);
  });

  it('conversa com as rotas da aplicação, como a pessoa logada', async () => {
    const res = await fetch(`${base}/api/dolfinhos`, {
      method: 'POST',
      headers: { authorization: 'Bearer ana:ADMIN', 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'quantos clientes?' }),
    });
    const events: DolfinhosEvent[] = [];
    const parser = createSSEParser((e) => events.push(e));
    parser.feed(await res.text());
    parser.end();
    expect(events.find((e) => e.type === 'tool.result')).toMatchObject({ toolName: 'clientes_list', status: 'success', output: [{ nome: 'Ana' }] });
    expect(events.at(-1)).toMatchObject({ type: 'run.completed' });
    // Um agente só por padrão: nada de especialista para um catálogo pequeno.
    const names = (model.doStreamCalls[0]!.tools ?? []).map((t) => t.name);
    expect(names).toContain('propor_plano');
    expect(names).not.toContain('delegar_tarefa');
  });

  it('adminRoles decide quem administra (sem diferenciar maiúsculas)', async () => {
    expect((await fetch(`${base}/api/dolfinhos/settings`, { headers: { authorization: 'Bearer ana:ADMIN' } })).status).toBe(200);
    expect((await fetch(`${base}/api/dolfinhos/settings`, { headers: { authorization: 'Bearer bia:AGENT' } })).status).toBe(403);
    expect((await fetch(`${base}/api/dolfinhos/operators`, { headers: { authorization: 'Bearer ana:ADMIN' } })).status).toBe(200);
  });

  it('o Studio fica embaixo do prefixo global e aponta para ele', async () => {
    const html = await (await fetch(`${base}/api/dolfinhos/studio`)).text();
    expect(html).toContain('data-endpoint="/api/dolfinhos"');
    expect(html).toContain('href="/api/dolfinhos/studio/assets/studio.css"');
    expect(html).toContain('AI assistant · crm');
    expect((await fetch(`${base}/api/dolfinhos/studio/assets/studio.css`)).status).toBe(200);
  });
});
