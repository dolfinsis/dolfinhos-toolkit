import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { doctor } from '../src/doctor.js';
import { configSource, detectProject, envAdditions, ignoresEnv, init, installCommand, PROVIDERS, patchAppModule, readMain } from '../src/init.js';

const APP_MODULE = `import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { UsersModule } from './users/users.module';

@Module({
  imports: [ConfigModule.forRoot(), UsersModule],
  controllers: [],
})
export class AppModule {}
`;

describe('patchAppModule', () => {
  it('importa e registra o módulo no imports do @Module', () => {
    const out = patchAppModule(APP_MODULE, './dolfinhos.config') as string;
    expect(out).toContain("import { UsersModule } from './users/users.module';\nimport { DolfinhosModule } from '@dolfinhos/nestjs';\nimport { dolfinhosConfig } from './dolfinhos.config';\n");
    expect(out).toContain('imports: [DolfinhosModule.forRoot(dolfinhosConfig), ConfigModule.forRoot(), UsersModule],');
  });

  it('cria o imports quando não há, aceita lista vazia e não registra duas vezes', () => {
    const none = patchAppModule("import { Module } from '@nestjs/common';\n\n@Module({ controllers: [] })\nexport class AppModule {}\n", './dolfinhos.config') as string;
    expect(none).toContain('@Module({\n  imports: [DolfinhosModule.forRoot(dolfinhosConfig)], controllers: [] })');
    const empty = patchAppModule("import { Module } from '@nestjs/common';\n@Module({\n  imports: [],\n})\nexport class AppModule {}\n", './dolfinhos.config') as string;
    expect(empty).toContain('imports: [DolfinhosModule.forRoot(dolfinhosConfig)],');
    expect(patchAppModule(APP_MODULE.replace('UsersModule]', 'UsersModule, DolfinhosModule.forRoot(x)]'), './c')).toBe('already');
  });

  it('não mexe quando o formato é outro (dois @Module ou nenhum)', () => {
    expect(patchAppModule('export const x = 1;\n', './c')).toBeNull();
    expect(patchAppModule(`${APP_MODULE}\n@Module({})\nexport class Outro {}\n`, './c')).toBeNull();
  });
});

describe('arquivos', () => {
  it('.env só ganha o que falta e o .gitignore é conferido', () => {
    expect(envAdditions('PORT=3000\n', { DEEPSEEK_API_KEY: 'sk' })).toBe('\n# Dolfinhos\nDEEPSEEK_API_KEY=sk\n');
    expect(envAdditions('DEEPSEEK_API_KEY=antiga\n', { DEEPSEEK_API_KEY: 'sk' })).toBe('');
    expect(envAdditions('', { OPENAI_API_KEY: '' })).toBe('# Dolfinhos\nOPENAI_API_KEY=\n');
    expect(ignoresEnv('node_modules\n.env\n')).toBe(true);
    expect(ignoresEnv('node_modules\n.env.example\n')).toBe(false);
    expect(ignoresEnv('/.env*\n')).toBe(true);
  });

  it('lê o prefixo global e a porta do main.ts e leva para a configuração', () => {
    const main = "async function bootstrap() {\n  const app = await NestFactory.create(AppModule);\n  app.setGlobalPrefix('/api/');\n  await app.listen(process.env.PORT ?? 3333);\n}";
    expect(readMain(main)).toEqual({ globalPrefix: 'api', port: 3333 });
    expect(readMain('await app.listen(3000);')).toEqual({ globalPrefix: null, port: 3000 });
    const config = configSource({ appName: 'crm', provider: PROVIDERS[0]!, postgres: false, globalPrefix: 'api', port: 3333 });
    expect(config).toContain("globalPrefix: 'api',");
    expect(config).toContain('apiUrl: `http://127.0.0.1:${process.env.PORT ?? 3333}`,');
    expect(configSource({ appName: 'crm', provider: PROVIDERS[0]!, postgres: false })).not.toContain('apiUrl');
  });

  it('o comando de instalação segue o gerenciador do projeto', () => {
    expect(installCommand('npm', ['a'])).toEqual(['npm', ['install', 'a']]);
    expect(installCommand('pnpm', ['a'])).toEqual(['pnpm', ['add', 'a']]);
  });

  it('a configuração gerada usa o provedor escolhido e só importa o Postgres quando pedido', () => {
    const memory = configSource({ appName: 'crm', provider: PROVIDERS[1]!, postgres: false });
    expect(memory).toContain("import { anthropicProvider } from '@dolfinhos/providers';");
    expect(memory).toContain("process.env.ANTHROPIC_API_KEY ?? ''");
    expect(memory).not.toContain("from 'pg'");
    const pg = configSource({ appName: 'crm', provider: PROVIDERS[0]!, postgres: true });
    expect(pg).toContain("import { postgresStores } from '@dolfinhos/db-postgres';");
    expect(pg).toContain('stores: postgresStores(new Pool(');
  });
});

describe('init', () => {
  let dir = '';
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  async function nestProject(extra: Record<string, string> = {}) {
    dir = await mkdtemp(join(tmpdir(), 'dolfinhos-init-'));
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: '@empresa/crm', dependencies: { '@nestjs/core': '^11.0.0', zod: '^3.23.0' } }));
    await writeFile(join(dir, 'pnpm-lock.yaml'), '');
    await mkdir(join(dir, 'src'));
    await writeFile(join(dir, 'src/app.module.ts'), APP_MODULE);
    for (const [file, content] of Object.entries(extra)) await writeFile(join(dir, file), content);
    return dir;
  }

  /** Responde cada pergunta quando ela aparece (o readline descarta linhas que chegam antes). */
  function answering(answers: string[]) {
    const input = new PassThrough();
    const output = new PassThrough();
    let text = '';
    output.on('data', (chunk: Buffer) => {
      text += chunk.toString();
      if (/(: |\] )$/.test(text) && answers.length) setImmediate(() => input.write(`${answers.shift()}\n`));
    });
    return { input, output, text: () => text };
  }

  it('pergunta modelo e chave, instala com o gerenciador do projeto e configura tudo', async () => {
    await nestProject({ '.gitignore': 'node_modules\n' });
    const io = answering(['2', 'sk-ant-teste', 's']);
    const run = vi.fn(async () => 0);
    const fetchImpl = vi.fn(async () => Response.json({ data: [] })) as unknown as typeof fetch;

    const code = await init({ dir, yes: false, install: true, version: '0.6.0', input: io.input, output: io.output, run, fetch: fetchImpl });
    expect(code).toBe(0);

    expect(run).toHaveBeenCalledWith('pnpm', ['add', '@dolfinhos/nestjs@^0.6.0', '@dolfinhos/core@^0.6.0', '@dolfinhos/server@^0.6.0', '@dolfinhos/providers@^0.6.0', 'ai@^7'], dir);
    expect(io.text()).toContain('o Dolfinhos precisa do zod 4');
    const config = await readFile(join(dir, 'src/dolfinhos.config.ts'), 'utf8');
    expect(config).toContain("appName: 'crm'");
    expect(config).toContain('anthropicProvider');
    expect(await readFile(join(dir, 'src/app.module.ts'), 'utf8')).toContain('DolfinhosModule.forRoot(dolfinhosConfig), ConfigModule.forRoot()');
    expect(await readFile(join(dir, '.env'), 'utf8')).toContain('ANTHROPIC_API_KEY=sk-ant-teste');
    expect(await readFile(join(dir, '.gitignore'), 'utf8')).toBe('node_modules\n.env\n');
    // A chave não aparece na tela.
    expect(io.text()).not.toContain('sk-ant-teste');
    expect(io.text()).toContain('/dolfinhos/studio');
  });

  it('com --yes não pergunta: usa o padrão, deixa a chave para depois e roda de novo sem estragar', async () => {
    await nestProject();
    const output = new PassThrough();
    let text = '';
    output.on('data', (c: Buffer) => (text += c.toString()));
    const run = vi.fn(async () => 0);
    expect(await init({ dir, yes: true, install: true, version: '0.6.0', output, run })).toBe(0);
    expect(await readFile(join(dir, '.env'), 'utf8')).toBe('# Dolfinhos\nDEEPSEEK_API_KEY=\n');
    expect(text).toContain('Falta: Preencha DEEPSEEK_API_KEY');

    const before = await readFile(join(dir, 'src/app.module.ts'), 'utf8');
    expect(await init({ dir, yes: true, install: false, version: '0.6.0', output })).toBe(0);
    expect(await readFile(join(dir, 'src/app.module.ts'), 'utf8')).toBe(before);
    expect(text).toContain('já registra o DolfinhosModule');
  });

  it('com DATABASE_URL, instala o adaptador do Postgres', async () => {
    await nestProject({ '.env': 'DATABASE_URL=postgres://x\nDEEPSEEK_API_KEY=sk\n' });
    const run = vi.fn(async () => 0);
    await init({ dir, yes: true, install: true, version: '0.6.0', output: new PassThrough(), run });
    expect((run.mock.calls[0] as unknown as [string, string[]])[1]).toEqual(expect.arrayContaining(['@dolfinhos/db-postgres@^0.6.0', 'pg']));
    expect(await readFile(join(dir, 'src/dolfinhos.config.ts'), 'utf8')).toContain('postgresStores');
  });

  it('se a instalação falha, não altera o código', async () => {
    await nestProject();
    const code = await init({ dir, yes: true, install: true, version: '0.6.0', output: new PassThrough(), run: async () => 1 });
    expect(code).toBe(1);
    expect(await readFile(join(dir, 'src/app.module.ts'), 'utf8')).toBe(APP_MODULE);
  });

  it('fora do NestJS, aponta o caminho certo', async () => {
    dir = await mkdtemp(join(tmpdir(), 'dolfinhos-init-'));
    await writeFile(join(dir, 'package.json'), JSON.stringify({ dependencies: { express: '^5' } }));
    const output = new PassThrough();
    let text = '';
    output.on('data', (c: Buffer) => (text += c.toString()));
    expect(await init({ dir, yes: true, install: false, version: '0.6.0', output })).toBe(1);
    expect(text).toContain('Express, Fastify e Next.js');
    expect((await detectProject(dir))!.framework).toBe('express');
  });
});

describe('doctor', () => {
  const app = (routes: Record<string, () => Response>) =>
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname + (init?.method === 'POST' ? ':post' : '');
      return routes[path]?.() ?? new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;
  const sse = (...events: object[]) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });

  it('confere Studio, login, ações e modelo', async () => {
    const lines: string[] = [];
    const fetchImpl = app({
      '/dolfinhos/studio': () => new Response('<html>'),
      '/dolfinhos/settings': () => Response.json({}),
      '/dolfinhos/capabilities': () => Response.json([{ name: 'a' }, { name: 'b' }]),
      '/dolfinhos:post': () => sse({ type: 'text.delta' }, { type: 'run.completed' }),
    });
    expect(await doctor({ url: 'http://localhost:3000/dolfinhos', token: 'tk', fetch: fetchImpl, log: (l) => lines.push(l) })).toBe(0);
    expect(lines.join('\n')).toContain('2 ações descobertas');
    expect(lines.at(-1)).toContain('Tudo certo');
  });

  it('explica 401, 403, nenhuma ação e chave recusada', async () => {
    const run = async (routes: Record<string, () => Response>) => {
      const lines: string[] = [];
      await doctor({ url: 'http://localhost:3000/dolfinhos', token: 'tk', fetch: app(routes), log: (l) => lines.push(l) });
      return lines.join('\n');
    };
    const studio = { '/dolfinhos/studio': () => new Response('<html>') };
    expect(await run({ ...studio, '/dolfinhos/settings': () => new Response('{}', { status: 401 }) })).toContain('req.user');
    expect(await run({ ...studio, '/dolfinhos/settings': () => new Response('{}', { status: 403 }) })).toContain('adminRoles');
    const out = await run({
      ...studio,
      '/dolfinhos/settings': () => Response.json({}),
      '/dolfinhos/capabilities': () => Response.json([]),
      '/dolfinhos:post': () => sse({ type: 'run.error', code: 'provider_error', message: 'Incorrect API key' }),
    });
    expect(out).toContain('Nenhuma rota virou ação');
    expect(out).toContain('Confira a chave do modelo');
    expect(await run({})).toContain('setGlobalPrefix');
  });
});
