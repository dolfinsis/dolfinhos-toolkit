import 'reflect-metadata';
import { createInterface } from 'node:readline';
import { Controller, Get, Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AiIgnore, DolfinhosModule, type DolfinhosModuleOptions } from '@dolfinhos/nestjs';
import pg from 'pg';
import { readConfig, type StandaloneConfig } from './env.js';
import { standaloneOptions } from './options.js';

@AiIgnore()
@Controller()
class HealthController {
  @Get('health')
  health() {
    return { ok: true };
  }
}

/** Lê a especificação OpenAPI (JSON) da aplicação, com o token de serviço se houver. */
export async function loadSpec(config: StandaloneConfig, doFetch: typeof fetch = fetch): Promise<Record<string, any>> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (config.app.serviceToken) headers.authorization = `Bearer ${config.app.serviceToken}`;
  let res: Response;
  try {
    res = await doFetch(config.app.openapiUrl, { headers, signal: AbortSignal.timeout(15_000) });
  } catch (error) {
    throw new Error(`Não consegui ler a especificação em ${config.app.openapiUrl}: ${(error as Error).message}. A aplicação está no ar?`);
  }
  if (!res.ok) throw new Error(`A especificação em ${config.app.openapiUrl} respondeu ${res.status}.`);
  return parseSpec(await res.text(), config.app.openapiUrl);
}

function parseSpec(text: string, from: string): Record<string, any> {
  let spec: Record<string, any>;
  try {
    spec = JSON.parse(text);
  } catch {
    throw new Error(`A especificação de ${from} não é JSON. Aponte APP_OPENAPI_URL para a versão JSON (no Spring: /v3/api-docs).`);
  }
  if (typeof spec.openapi !== 'string' || !spec.openapi.startsWith('3')) throw new Error('Só OpenAPI 3 é aceito (no Spring, o springdoc já gera 3.x).');
  return spec;
}

/**
 * A aplicação Nest do servidor separado (sem escutar a porta): rotas do
 * Dolfinhos, `/health` e a página do Studio em `/studio`. Útil para testes
 * com armazenamentos em memória.
 */
export async function createStandaloneApp(config: StandaloneConfig, spec: Record<string, any>, options: DolfinhosModuleOptions<any>): Promise<NestExpressApplication> {
  // A página do Studio vem do módulo, em /studio (não em /dolfinhos/studio, para os links que já existem).
  const embedded = config.auth.kind === 'embedded';
  const studio = config.studio.enabled
    ? { ...(embedded ? {} : { path: 'studio' }), appName: config.app.description ?? spec.info?.title ?? 'a aplicação', ...(config.studio.appUrl ? { appUrl: config.studio.appUrl } : {}) }
    : false;

  @Module({ imports: [DolfinhosModule.forRoot({ ...options, studio })], controllers: [HealthController] })
  class StandaloneModule {}

  const app = await NestFactory.create<NestExpressApplication>(StandaloneModule, {
    cors: config.corsOrigins.length ? { origin: config.corsOrigins, credentials: true } : false,
    logger: ['error', 'warn'],
  });
  if (embedded) {
    // Só a aplicação que nos iniciou fala com este processo: o caminho base que ela informa entra nos links do Studio.
    app.use((req: { method: string; headers: Record<string, unknown>; originalUrl: string }, res: { writeHead(status: number, headers: Record<string, string>): { end(body: string): void } }, next: () => void) => {
      // Outro site mandando um pedido com o cookie da pessoa (CSRF). Com Authorization, foi código que tem o token.
      if (req.headers['sec-fetch-site'] === 'cross-site' && !req.headers.authorization && req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' }).end('{"message":"Pedido de outro site recusado."}');
        return;
      }
      const prefix = req.headers['x-forwarded-prefix'];
      if (typeof prefix === 'string' && /^(\/[\w.~-]+)+$/.test(prefix)) req.originalUrl = prefix + req.originalUrl;
      next();
    });
  }
  // Casos de avaliação e bases de conhecimento passam dos 100 KB padrão.
  app.useBodyParser('json', { limit: '2mb' });
  app.disable('x-powered-by');
  return app;
}

/**
 * Sobe o Dolfinhos ao lado de uma aplicação em qualquer linguagem: lê o
 * ambiente, a especificação OpenAPI, cria as tabelas no Postgres e atende em
 * `/dolfinhos` (chat, aprovações, operadores), `/studio` e `/health`.
 */
export async function startStandalone(config: StandaloneConfig = readConfig(), given?: Record<string, any>): Promise<INestApplication> {
  const spec = given ?? (await loadSpec(config));
  const embedded = config.auth.kind === 'embedded';
  const pool = config.databaseUrl ? new pg.Pool({ connectionString: config.databaseUrl, max: 10 }) : null;
  try {
    await pool?.query('select 1');
  } catch (error) {
    await pool?.end().catch(() => {});
    throw new Error(`Não consegui conectar ao Postgres (DATABASE_URL): ${(error as Error).message}`);
  }
  const options = {
    ...standaloneOptions(config, { pool, spec }),
    onError: (error: unknown) => console.error('[dolfinhos]', error instanceof Error ? error.message : error),
  };
  const app = await createStandaloneApp(config, spec, options);
  app.enableShutdownHooks();
  await app.listen(config.port, embedded ? '127.0.0.1' : '0.0.0.0');
  const close = app.close.bind(app);
  app.close = async () => {
    await close();
    await pool?.end();
  };
  if (!embedded) console.log(`[dolfinhos] no ar na porta ${config.port}, com ${Object.keys(spec.paths ?? {}).length} caminhos de ${spec.info?.title ?? 'API'}.${config.studio.enabled ? ' Studio em /studio.' : ''}`);
  return app;
}

/**
 * Sobe o motor dentro de outra aplicação (pacotes Python e Java). A primeira
 * linha da entrada padrão é o OpenAPI; a porta escolhida sai em
 * `DOLFINHOS_READY {"port":…}`. Quando a entrada fecha, a aplicação morreu
 * (até com `kill -9`) e o motor sai junto.
 */
export async function startEmbedded(config: StandaloneConfig = readConfig()): Promise<void> {
  const lines = createInterface({ input: process.stdin });
  let app: INestApplication | undefined;
  let given = false;
  lines.on('close', () => {
    setTimeout(() => process.exit(0), 5_000).unref();
    void Promise.resolve(app?.close()).finally(() => process.exit(0));
  });
  const spec = await new Promise<Record<string, any>>((resolve, reject) => {
    lines.on('line', (line) => {
      if (given) return;
      given = true;
      try {
        resolve(parseSpec(line, 'a aplicação'));
      } catch (error) {
        reject(error);
      }
    });
  });
  app = await startStandalone(config, spec);
  console.log(`DOLFINHOS_READY ${JSON.stringify({ port: app.getHttpServer().address().port })}`);
}
