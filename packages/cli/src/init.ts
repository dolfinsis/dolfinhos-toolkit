import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { createInterface, type Interface } from 'node:readline/promises';

// --- o que dá para descobrir sem perguntar ------------------------------------

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';
export type Framework = 'nestjs' | 'express' | 'fastify' | 'next' | 'other';

export interface Project {
  dir: string;
  name: string;
  framework: Framework;
  pm: PackageManager;
  /** Pacotes que já estão no package.json (dependências e de desenvolvimento), com a versão pedida. */
  deps: Record<string, string>;
  /** Pasta do código (o `sourceRoot` do nest-cli.json, ou `src`). */
  srcDir: string;
  /** O arquivo do AppModule, se existir. */
  appModule: string | null;
  /** `app.setGlobalPrefix(...)` do main.ts. */
  globalPrefix: string | null;
  /** Porta fixa do `app.listen(...)` no main.ts (o padrão do Nest é 3000). */
  port: number;
}

/** Prefixo global e porta, lidos do main.ts. */
export function readMain(source: string): { globalPrefix: string | null; port: number } {
  const prefix = /setGlobalPrefix\(\s*['"`]\/?([^'"`]+?)\/?['"`]/.exec(source)?.[1] ?? null;
  const port = /\.listen\(\s*(?:[\w.]+\s*(?:\?\?|\|\|)\s*)?(\d{2,5})\b/.exec(source)?.[1];
  return { globalPrefix: prefix, port: port ? Number(port) : 3000 };
}

export async function detectProject(dir: string): Promise<Project | null> {
  const pkgFile = join(dir, 'package.json');
  if (!existsSync(pkgFile)) return null;
  const pkg = JSON.parse(await readFile(pkgFile, 'utf8')) as { name?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  const deps = { ...pkg.devDependencies, ...pkg.dependencies };
  const framework: Framework = deps['@nestjs/core'] ? 'nestjs' : deps.next ? 'next' : deps.fastify ? 'fastify' : deps.express ? 'express' : 'other';
  const pm: PackageManager = existsSync(join(dir, 'pnpm-lock.yaml'))
    ? 'pnpm'
    : existsSync(join(dir, 'yarn.lock'))
      ? 'yarn'
      : existsSync(join(dir, 'bun.lockb')) || existsSync(join(dir, 'bun.lock'))
        ? 'bun'
        : 'npm';
  let srcDir = 'src';
  try {
    const nest = JSON.parse(await readFile(join(dir, 'nest-cli.json'), 'utf8')) as { sourceRoot?: string };
    if (typeof nest.sourceRoot === 'string' && nest.sourceRoot) srcDir = nest.sourceRoot.replace(/\/+$/, '');
  } catch {
    // Sem nest-cli.json: o padrão do Nest.
  }
  const appModule = join(dir, srcDir, 'app.module.ts');
  const mainFile = join(dir, srcDir, 'main.ts');
  const main = existsSync(mainFile) ? readMain(await readFile(mainFile, 'utf8')) : { globalPrefix: null, port: 3000 };
  return { dir, name: (pkg.name ?? 'a aplicação').replace(/^@[^/]+\//, ''), framework, pm, deps, srcDir, appModule: existsSync(appModule) ? appModule : null, ...main };
}

export function installCommand(pm: PackageManager, packages: string[]): [string, string[]] {
  return [pm, [pm === 'npm' ? 'install' : 'add', ...packages]];
}

/** Maior versão principal pedida no package.json (`^3.22.4` → 3), ou null. */
export function majorOf(range: string | undefined): number | null {
  const match = range?.match(/(\d+)\./) ?? range?.match(/^\D*(\d+)$/);
  return match ? Number(match[1]) : null;
}

// --- provedores -----------------------------------------------------------------

export interface ProviderInfo {
  id: 'deepseek' | 'anthropic' | 'openai';
  label: string;
  factory: string;
  env: string;
  model: string;
  keysAt: string;
  models: { url: string; headers: (key: string) => Record<string, string> };
}

export const PROVIDERS: ProviderInfo[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    factory: 'deepseekProvider',
    env: 'DEEPSEEK_API_KEY',
    model: 'deepseek-chat',
    keysAt: 'platform.deepseek.com, em API keys',
    models: { url: 'https://api.deepseek.com/models', headers: (key) => ({ authorization: `Bearer ${key}` }) },
  },
  {
    id: 'anthropic',
    label: 'Claude (Anthropic)',
    factory: 'anthropicProvider',
    env: 'ANTHROPIC_API_KEY',
    model: 'claude-sonnet-5-5',
    keysAt: 'platform.claude.com, em API keys',
    models: { url: 'https://api.anthropic.com/v1/models', headers: (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01' }) },
  },
  {
    id: 'openai',
    label: 'ChatGPT (OpenAI)',
    factory: 'openaiProvider',
    env: 'OPENAI_API_KEY',
    model: 'gpt-4.1-mini',
    keysAt: 'platform.openai.com, em API keys',
    models: { url: 'https://api.openai.com/v1/models', headers: (key) => ({ authorization: `Bearer ${key}` }) },
  },
];

/** `true` se a chave lista os modelos; senão a mensagem para a pessoa. */
export async function checkKey(provider: ProviderInfo, key: string, doFetch: typeof fetch = fetch): Promise<true | string> {
  try {
    const res = await doFetch(provider.models.url, { headers: provider.models.headers(key), signal: AbortSignal.timeout(10_000) });
    if (res.ok) return true;
    if (res.status === 401 || res.status === 403) return `${provider.label} recusou a chave (${res.status}). Confira se copiou inteira.`;
    return `${provider.label} respondeu ${res.status}. A chave foi guardada assim mesmo; teste depois com "dolfinhos doctor".`;
  } catch (error) {
    return `Não consegui falar com ${provider.label} (${(error as Error).message}). A chave foi guardada assim mesmo.`;
  }
}

// --- arquivos -------------------------------------------------------------------

export function configSource({ appName, provider, postgres, globalPrefix = null, port = 3000 }: { appName: string; provider: ProviderInfo; postgres: boolean; globalPrefix?: string | null; port?: number }) {
  const app = [
    globalPrefix ? `  // O mesmo app.setGlobalPrefix do main.ts.\n  globalPrefix: ${quote(globalPrefix)},\n` : '',
    port !== 3000 ? `  // Onde a própria API atende, para as ações chamarem as rotas como o usuário.\n  apiUrl: \`http://127.0.0.1:\${process.env.PORT ?? ${port}}\`,\n` : '',
  ].join('');
  return `import { defineDolfinhos } from '@dolfinhos/nestjs';
import { ${provider.factory} } from '@dolfinhos/providers';
${postgres ? "import { postgresStores } from '@dolfinhos/db-postgres';\nimport { Pool } from 'pg';\n" : ''}
// Lê o .env se a aplicação ainda não leu (o Nest não lê sozinho). Não troca o que já está no ambiente.
try {
  process.loadEnvFile();
} catch {
  // Sem .env: valem as variáveis do ambiente.
}

/**
 * Configuração do Dolfinhos. As ações vêm das rotas da aplicação; aqui você
 * diz quem é o usuário e qual modelo usar. O resto tem padrão e pode ser
 * trocado aqui mesmo (regras, operadores, armazenamento): veja defineDolfinhos.
 */
export const dolfinhosConfig = defineDolfinhos({
  appName: ${quote(appName)},

  // Quem está pedindo: o usuário que o seu guard de autenticação pôs na requisição.
  // Ajuste os campos ao formato do seu usuário. Sem usuário, o Dolfinhos responde 401.
  context: (req) => {
    const user = req.user;
    if (!user) return null;
    const id = String(user.id ?? user.sub);
    const tenantId = user.tenantId != null ? String(user.tenantId) : null;
    const roles: string[] = user.roles ?? (user.role ? [user.role] : []);
    return { actor: { type: 'user', id, tenantId, roles }, tenantId, userId: id };
  },

  // Quem administra a IA: regras, auditoria e operadores no Studio.
  adminRoles: ['ADMIN'],

  model: ${provider.factory}().model(process.env.${provider.env} ?? '', process.env.DOLFINHOS_MODEL ?? '${provider.model}'),
${app ? `\n${app}` : ''}${
  postgres
    ? `
  // Conversas, regras, auditoria e memória no Postgres (schema "dolfinhos", criado ao subir).
  stores: postgresStores(new Pool({ connectionString: process.env.DATABASE_URL, max: 4 })),
`
    : `
  // Sem "stores", tudo fica em memória e some ao reiniciar: bom para experimentar.
  // Para guardar: npm i @dolfinhos/db-postgres pg e
  // stores: postgresStores(new Pool({ connectionString: process.env.DATABASE_URL })),
`
}});
`;
}

/** Texto em aspas simples, como o resto do arquivo gerado. */
const quote = (text: string) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/** Caminho de import de `to` a partir do arquivo `from`, sem extensão (`./dolfinhos.config`). */
export function importPath(from: string, to: string) {
  const rel = relative(dirname(from), to).split(sep).join('/').replace(/\.ts$/, '');
  return rel.startsWith('.') ? rel : `./${rel}`;
}

/**
 * Registra o módulo no AppModule. Devolve o arquivo novo, `'already'` se já
 * está lá, ou `null` quando o formato não é o esperado (aí a pessoa cola à mão).
 */
export function patchAppModule(source: string, configImport: string): string | 'already' | null {
  if (/\bDolfinhosModule\b/.test(source)) return 'already';
  if ((source.match(/@Module\s*\(\s*\{/g) ?? []).length !== 1) return null;
  const lines = `import { DolfinhosModule } from '@dolfinhos/nestjs';\nimport { dolfinhosConfig } from '${configImport}';\n`;
  const lastImport = [...source.matchAll(/^import[\s\S]*?from\s+['"][^'"]+['"];?[ \t]*$/gm)].pop();
  const at = lastImport ? lastImport.index + lastImport[0].length + 1 : 0;
  let out = source.slice(0, at) + lines + (lastImport ? '' : '\n') + source.slice(at);

  const decorator = /@Module\s*\(\s*\{/.exec(out)!;
  const body = out.slice(decorator.index + decorator[0].length);
  const imports = /^(\s*)imports\s*:\s*\[/m.exec(body);
  // Só o `imports` do próprio @Module (antes de `})`), não de outro objeto do arquivo.
  const end = body.search(/\}\s*\)/);
  const entry = 'DolfinhosModule.forRoot(dolfinhosConfig)';
  if (imports && imports.index < end) {
    const pos = decorator.index + decorator[0].length + imports.index + imports[0].length;
    const empty = /^\s*\]/.test(out.slice(pos));
    out = out.slice(0, pos) + (empty ? entry : `${entry}, `) + out.slice(pos);
  } else {
    const pos = decorator.index + decorator[0].length;
    out = `${out.slice(0, pos)}\n  imports: [${entry}],${out.slice(pos)}`;
  }
  return out;
}

/** Linhas a acrescentar no .env (só as que faltam). */
export function envAdditions(current: string, values: Record<string, string>): string {
  const has = (name: string) => new RegExp(`^\\s*(export\\s+)?${name}\\s*=`, 'm').test(current);
  const lines = Object.entries(values)
    .filter(([name]) => !has(name))
    .map(([name, value]) => `${name}=${value}`);
  if (!lines.length) return '';
  return `${current && !current.endsWith('\n') ? '\n' : ''}${current ? '\n' : ''}# Dolfinhos\n${lines.join('\n')}\n`;
}

export function ignoresEnv(gitignore: string) {
  return gitignore.split(/\r?\n/).some((line) => /^\/?\.env(\*|\.\*)?$/.test(line.trim()));
}

export function readEnvValue(env: string, name: string): string | undefined {
  const match = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*(.*)$`, 'm').exec(env);
  const value = match?.[1]?.trim().replace(/^(['"])(.*)\1$/, '$2');
  return value || undefined;
}

// --- o comando --------------------------------------------------------------------

export interface InitOptions {
  dir: string;
  yes: boolean;
  provider?: string;
  install: boolean;
  version: string;
  /** Para testes: entrada e saída. */
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  run?: (command: string, args: string[], cwd: string) => Promise<number>;
  fetch?: typeof fetch;
}

const runCommand = (command: string, args: string[], cwd: string) =>
  new Promise<number>((done) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
    child.on('close', (code) => done(code ?? 1));
    child.on('error', () => done(1));
  });

export async function init(options: InitOptions): Promise<number> {
  const out = options.output ?? process.stdout;
  const say = (text = '') => out.write(`${text}\n`);
  const project = await detectProject(options.dir);
  if (!project) {
    say('Não achei um package.json aqui. Rode na pasta da sua aplicação.');
    return 1;
  }
  if (project.framework !== 'nestjs') {
    const how =
      project.framework === 'other'
        ? 'Para Java, .NET, Go ou Python, use o servidor separado (imagem Docker): veja "Começo rápido (Java, .NET, Go, Python)" no README.'
        : 'Para Express, Fastify e Next.js, o Dolfinhos roda como servidor separado e lê o OpenAPI da aplicação: veja "Começo rápido (Express, Fastify, Next.js)" no README.';
    say(`Este comando por enquanto configura aplicações NestJS sozinho. ${how}`);
    say('https://github.com/dolfinsis/dolfinhos-toolkit#readme');
    return 1;
  }

  // Sem terminal (CI) ou com --yes: segue com os padrões, sem perguntar.
  const interactive = !options.yes && (options.input !== undefined || process.stdin.isTTY === true);
  const rl: Interface | null = interactive ? createInterface({ input: options.input ?? process.stdin, output: out, terminal: options.input === undefined }) : null;
  const ask = async (question: string, fallback = '') => (rl ? (await rl.question(question)).trim() || fallback : fallback);
  const askSecret = async (question: string) => {
    if (!rl) return '';
    out.write(question);
    const writer = rl as unknown as { _writeToOutput?: (s: string) => void };
    const original = writer._writeToOutput;
    writer._writeToOutput = () => {};
    try {
      return (await rl.question('')).trim();
    } finally {
      writer._writeToOutput = original;
      out.write('\n');
    }
  };

  try {
    say(`Dolfinhos em ${project.name} (NestJS, ${project.pm}).`);
    say();

    // 1. Provedor e chave do modelo.
    let provider = PROVIDERS.find((p) => p.id === options.provider);
    if (options.provider && !provider) {
      say(`Provedor "${options.provider}" desconhecido. Use: ${PROVIDERS.map((p) => p.id).join(', ')}.`);
      return 1;
    }
    if (!provider && !rl) provider = PROVIDERS[0]!;
    if (!provider) {
      say('Qual modelo de IA vai usar?');
      PROVIDERS.forEach((p, i) => say(`  ${i + 1}. ${p.label}`));
      const choice = await ask('Número [1]: ', '1');
      provider = PROVIDERS[Number(choice) - 1] ?? PROVIDERS[0]!;
    }

    const envFile = join(project.dir, '.env');
    const env = existsSync(envFile) ? await readFile(envFile, 'utf8') : '';
    let key = readEnvValue(env, provider.env) ?? process.env[provider.env] ?? '';
    if (key) say(`Chave ${provider.env} já configurada.`);
    else if (rl) {
      say(`Cole a chave do ${provider.label} (crie em ${provider.keysAt}). Ela vai para o .env; Enter para pôr depois.`);
      for (let attempt = 0; attempt < 3 && !key; attempt++) {
        const typed = await askSecret('Chave: ');
        if (!typed) break;
        const ok = await checkKey(provider, typed, options.fetch);
        if (ok === true) {
          key = typed;
          say('Chave aceita.');
        } else {
          say(ok);
          if (!/recusou/.test(ok)) key = typed;
        }
      }
    }

    // 2. Banco: o Postgres do DATABASE_URL, se houver; senão, em memória.
    const hasDatabase = Boolean(readEnvValue(env, 'DATABASE_URL') ?? process.env.DATABASE_URL);
    const postgres = hasDatabase && /^s/i.test(await ask('Achei DATABASE_URL. Guardar conversas, regras e auditoria nesse Postgres? [S/n] ', 's'));

    // 3. Pacotes.
    const version = `^${options.version}`;
    const wanted = ['@dolfinhos/nestjs', '@dolfinhos/core', '@dolfinhos/server', '@dolfinhos/providers'].map((p) => `${p}@${version}`);
    if (postgres) wanted.push(`@dolfinhos/db-postgres@${version}`, ...(project.deps.pg ? [] : ['pg']));
    if (!project.deps.ai) wanted.push('ai@^7');
    const zod = majorOf(project.deps.zod);
    if (zod === null) wanted.push('zod@^4');
    else if (zod < 4) say(`Aviso: o projeto usa zod ${project.deps.zod}; o Dolfinhos precisa do zod 4. Atualize quando puder (o zod 4 lê os schemas da v3 com "zod/v3").`);

    const [command, args] = installCommand(project.pm, wanted);
    if (options.install) {
      say();
      say(`Vou instalar: ${wanted.join(' ')}`);
      const go = await ask('Continuar? [S/n] ', 's');
      if (!/^s/i.test(go)) {
        say('Nada foi instalado nem alterado.');
        return 1;
      }
      const code = await (options.run ?? runCommand)(command, args, project.dir);
      if (code !== 0) {
        say(`A instalação falhou (${command} saiu com código ${code}). Nada foi alterado no código.`);
        return 1;
      }
    }

    // 4. Arquivos.
    const configFile = join(project.dir, project.srcDir, 'dolfinhos.config.ts');
    const done: string[] = [];
    const todo: string[] = [];
    if (existsSync(configFile)) say(`Já existe ${relative(project.dir, configFile)}: mantido.`);
    else {
      await writeFile(configFile, configSource({ appName: project.name, provider, postgres, globalPrefix: project.globalPrefix, port: project.port }));
      done.push(`criei ${relative(project.dir, configFile)}`);
    }

    if (project.appModule) {
      const source = await readFile(project.appModule, 'utf8');
      const patched = patchAppModule(source, importPath(project.appModule, configFile));
      if (patched === 'already') say('O AppModule já registra o DolfinhosModule.');
      else if (patched) {
        await writeFile(project.appModule, patched);
        done.push(`registrei o módulo em ${relative(project.dir, project.appModule)}`);
      } else todo.push(`No AppModule, acrescente em imports: DolfinhosModule.forRoot(dolfinhosConfig) (de '@dolfinhos/nestjs' e '${importPath(project.appModule, configFile)}').`);
    } else todo.push(`Não achei ${project.srcDir}/app.module.ts. No módulo raiz, acrescente em imports: DolfinhosModule.forRoot(dolfinhosConfig).`);

    const additions = envAdditions(env, { [provider.env]: key });
    if (additions) {
      await writeFile(envFile, env + additions);
      done.push(key ? `guardei a chave em .env` : `deixei ${provider.env}= no .env para você preencher`);
    }
    if (!key) todo.push(`Preencha ${provider.env} no .env (crie a chave em ${provider.keysAt}).`);

    const gitignoreFile = join(project.dir, '.gitignore');
    const gitignore = existsSync(gitignoreFile) ? await readFile(gitignoreFile, 'utf8') : '';
    if (!ignoresEnv(gitignore)) {
      await writeFile(gitignoreFile, `${gitignore}${gitignore && !gitignore.endsWith('\n') ? '\n' : ''}.env\n`);
      done.push('pus .env no .gitignore');
    }

    say();
    if (done.length) say(`Pronto: ${done.join('; ')}.`);
    for (const item of todo) say(`Falta: ${item}`);
    const endpoint = `http://localhost:${project.port}/${project.globalPrefix ? `${project.globalPrefix}/` : ''}dolfinhos`;
    const custom = endpoint !== 'http://localhost:3000/dolfinhos';
    say();
    say('Agora:');
    say(`  1. Suba a aplicação (${project.pm === 'npm' ? 'npm run' : project.pm} start:dev).`);
    say(`  2. Abra ${endpoint}/studio logado na aplicação.`);
    say(`     Login por token (Bearer)? Abra ${endpoint}/studio#token=<seu token>.`);
    say(`  3. Se algo não responder: npx @dolfinhos/cli doctor${custom ? ` --url ${endpoint}` : ''} --token <seu token>`);
    if (!postgres) say('Os dados ficam em memória até você configurar o Postgres (veja o comentário no dolfinhos.config.ts).');
    return 0;
  } finally {
    rl?.close();
  }
}
