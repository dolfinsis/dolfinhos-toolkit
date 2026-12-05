import 'reflect-metadata';
import { Controller, Get, Module, Res, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AiIgnore, DolfinhosModule, type DolfinhosModuleOptions } from '@dolfinhos/nestjs';
import pg from 'pg';
import { readConfig, type StandaloneConfig } from './env.js';
import { standaloneOptions } from './options.js';
import { STUDIO_ASSETS, STUDIO_HEADERS, studioBuilt, studioHtml } from './studio-page.js';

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
  const text = await res.text();
  let spec: Record<string, any>;
  try {
    spec = JSON.parse(text);
  } catch {
    throw new Error(`A especificação em ${config.app.openapiUrl} não é JSON. Aponte APP_OPENAPI_URL para a versão JSON (no Spring: /v3/api-docs).`);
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
  const studio = config.studio.enabled && studioBuilt();
  if (config.studio.enabled && !studio) console.warn('[dolfinhos] A página do Studio não foi construída (dist/web): rode o build do pacote.');
  const html = studioHtml({ appName: config.app.description ?? spec.info?.title ?? 'a aplicação', appUrl: config.studio.appUrl });

  @AiIgnore()
  @Controller()
  class StudioController {
    @Get('studio')
    page(@Res() res: { set(h: Record<string, string>): { type(t: string): { send(b: string): void } } }) {
      res.set(STUDIO_HEADERS).type('html').send(html);
    }
  }

  @Module({ imports: [DolfinhosModule.forRoot(options)], controllers: studio ? [HealthController, StudioController] : [HealthController] })
  class StandaloneModule {}

  const app = await NestFactory.create<NestExpressApplication>(StandaloneModule, {
    cors: config.corsOrigins.length ? { origin: config.corsOrigins, credentials: true } : false,
    logger: ['error', 'warn'],
    // A Meta assina o corpo exato dos webhooks do WhatsApp.
    rawBody: true,
  });
  // Casos de avaliação e bases de conhecimento passam dos 100 KB padrão.
  app.useBodyParser('json', { limit: '2mb' });
  app.disable('x-powered-by');
  if (studio) app.useStaticAssets(STUDIO_ASSETS, { prefix: '/studio/assets/', index: false, setHeaders: (res) => res.setHeader('x-content-type-options', 'nosniff') });
  return app;
}

/**
 * Sobe o Dolfinhos ao lado de uma aplicação em qualquer linguagem: lê o
 * ambiente, a especificação OpenAPI, cria as tabelas no Postgres e atende em
 * `/dolfinhos` (chat, aprovações, operadores), `/studio` e `/health`.
 */
export async function startStandalone(config: StandaloneConfig = readConfig()): Promise<INestApplication> {
  const spec = await loadSpec(config);
  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });
  try {
    await pool.query('select 1');
  } catch (error) {
    await pool.end().catch(() => {});
    throw new Error(`Não consegui conectar ao Postgres (DATABASE_URL): ${(error as Error).message}`);
  }
  const options = {
    ...standaloneOptions(config, { pool, spec }),
    onError: (error: unknown) => console.error('[dolfinhos]', error instanceof Error ? error.message : error),
  };
  const app = await createStandaloneApp(config, spec, options);
  app.enableShutdownHooks();
  await app.listen(config.port, '0.0.0.0');
  const close = app.close.bind(app);
  app.close = async () => {
    await close();
    await pool.end();
  };
  console.log(`[dolfinhos] no ar na porta ${config.port}, com ${Object.keys(spec.paths ?? {}).length} caminhos de ${spec.info?.title ?? 'API'}.${config.studio.enabled ? ' Studio em /studio.' : ''}`);
  return app;
}
