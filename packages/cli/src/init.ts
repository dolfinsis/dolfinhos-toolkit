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
  return { dir, name: (pkg.name ?? 'my-app').replace(/^@[^/]+\//, ''), framework, pm, deps, srcDir, appModule: existsSync(appModule) ? appModule : null, ...main };
}

export function installCommand(pm: PackageManager, packages: string[]): [string, string[]] {
  return [pm, [pm === 'npm' ? 'install' : 'add', ...packages]];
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
    keysAt: 'platform.deepseek.com (API keys)',
    models: { url: 'https://api.deepseek.com/models', headers: (key) => ({ authorization: `Bearer ${key}` }) },
  },
  {
    id: 'anthropic',
    label: 'Claude (Anthropic)',
    factory: 'anthropicProvider',
    env: 'ANTHROPIC_API_KEY',
    model: 'claude-sonnet-5-5',
    keysAt: 'platform.claude.com (API keys)',
    models: { url: 'https://api.anthropic.com/v1/models', headers: (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01' }) },
  },
  {
    id: 'openai',
    label: 'ChatGPT (OpenAI)',
    factory: 'openaiProvider',
    env: 'OPENAI_API_KEY',
    model: 'gpt-4.1-mini',
    keysAt: 'platform.openai.com (API keys)',
    models: { url: 'https://api.openai.com/v1/models', headers: (key) => ({ authorization: `Bearer ${key}` }) },
  },
];

/** `true` se a chave lista os modelos; senão a mensagem para a pessoa. */
export async function checkKey(provider: ProviderInfo, key: string, doFetch: typeof fetch = fetch): Promise<true | string> {
  try {
    const res = await doFetch(provider.models.url, { headers: provider.models.headers(key), signal: AbortSignal.timeout(10_000) });
    if (res.ok) return true;
    if (res.status === 401 || res.status === 403) return `${provider.label} rejected the key (${res.status}). Check that you copied all of it.`;
    return `${provider.label} answered ${res.status}. The key was saved anyway; test it later with "dolfinhos doctor".`;
  } catch (error) {
    return `Couldn't reach ${provider.label} (${(error as Error).message}). The key was saved anyway.`;
  }
}

// --- arquivos -------------------------------------------------------------------

export function configSource({ appName, provider, postgres, globalPrefix = null, port = 3000 }: { appName: string; provider: ProviderInfo; postgres: boolean; globalPrefix?: string | null; port?: number }) {
  const app = [
    globalPrefix ? `  // The same as app.setGlobalPrefix in main.ts.\n  globalPrefix: ${quote(globalPrefix)},\n` : '',
    port !== 3000 ? `  // Where your own API listens, so actions can call its routes as the user.\n  apiUrl: \`http://127.0.0.1:\${process.env.PORT ?? ${port}}\`,\n` : '',
  ].join('');
  return `import { ${postgres ? 'postgresStores, ' : ''}${provider.factory} } from 'dolfinhos';
import { defineDolfinhos } from 'dolfinhos/nestjs';
${postgres ? "import { Pool } from 'pg';\n" : ''}
// Reads .env if the application hasn't yet (Nest doesn't by itself). Never replaces what is already in the environment.
try {
  process.loadEnvFile();
} catch {
  // No .env: the environment variables are used.
}

/**
 * Dolfinhos configuration. Actions come from your application's routes; here
 * you say who the user is and which model to use. Everything else has a default
 * you can change here (rules, operators, storage): see defineDolfinhos.
 */
export const dolfinhosConfig = defineDolfinhos({
  appName: ${quote(appName)},

  // Who is asking: the user your auth guard put in the request.
  // Adjust the fields to your user. Without a user, Dolfinhos answers 401.
  // Several companies? Always fill in tenantId: users without one share data.
  context: (req) => {
    const user = req.user;
    if (!user) return null;
    const id = String(user.id ?? user.sub);
    const tenantId = user.tenantId != null ? String(user.tenantId) : null;
    const roles: string[] = user.roles ?? (user.role ? [user.role] : []);
    return { actor: { type: 'user', id, tenantId, roles }, tenantId, userId: id };
  },

  // Who manages the AI: rules, audit and operators in the Studio.
  adminRoles: ['ADMIN'],

  model: ${provider.factory}().model(process.env.${provider.env} ?? '', process.env.DOLFINHOS_MODEL ?? '${provider.model}'),
${app ? `\n${app}` : ''}${
  postgres
    ? `
  // Conversations, rules, audit and memory in Postgres ("dolfinhos" schema, created on startup).
  stores: postgresStores(new Pool({ connectionString: process.env.DATABASE_URL, max: 4 })),
`
    : `
  // Without "stores", everything stays in memory and disappears on restart: fine for trying it out.
  // To keep it, install pg, import Pool and postgresStores, and add:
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
  const lines = `import { DolfinhosModule } from 'dolfinhos/nestjs';\nimport { dolfinhosConfig } from '${configImport}';\n`;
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
    say('No package.json here. Run this in your application folder.');
    return 1;
  }
  if (project.framework !== 'nestjs') {
    const how =
      project.framework === 'other'
        ? 'Python (FastAPI) and Java (Spring Boot) have their own packages, and other languages can use the separate server.'
        : 'For Express, Fastify and Next.js, Dolfinhos runs as a separate server that reads your OpenAPI document.';
    say(`For now, this command only sets up NestJS applications. ${how} See:`);
    say('https://github.com/dolfinsis/dolfinhos-toolkit/blob/main/docs/getting-started.md');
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
    say(`Dolfinhos in ${project.name} (NestJS, ${project.pm}).`);
    say();

    // 1. Provedor e chave do modelo.
    let provider = PROVIDERS.find((p) => p.id === options.provider);
    if (options.provider && !provider) {
      say(`Unknown provider "${options.provider}". Use: ${PROVIDERS.map((p) => p.id).join(', ')}.`);
      return 1;
    }
    if (!provider && !rl) provider = PROVIDERS[0]!;
    if (!provider) {
      say('Which AI provider will you use?');
      PROVIDERS.forEach((p, i) => say(`  ${i + 1}. ${p.label}`));
      const choice = await ask('Number [1]: ', '1');
      provider = PROVIDERS[Number(choice) - 1] ?? PROVIDERS[0]!;
    }

    const envFile = join(project.dir, '.env');
    const env = existsSync(envFile) ? await readFile(envFile, 'utf8') : '';
    let key = readEnvValue(env, provider.env) ?? process.env[provider.env] ?? '';
    if (key) say(`${provider.env} is already set.`);
    else if (rl) {
      say(`Paste your ${provider.label} key (create one at ${provider.keysAt}). It goes into .env. Press Enter to add it later.`);
      for (let attempt = 0; attempt < 3 && !key; attempt++) {
        const typed = await askSecret('Key: ');
        if (!typed) break;
        const ok = await checkKey(provider, typed, options.fetch);
        if (ok === true) {
          key = typed;
          say('Key accepted.');
        } else {
          say(ok);
          if (!/rejected the key/.test(ok)) key = typed;
        }
      }
    }

    // 2. Banco: o Postgres do DATABASE_URL, se houver; senão, em memória.
    const hasDatabase = Boolean(readEnvValue(env, 'DATABASE_URL') ?? process.env.DATABASE_URL);
    const postgres = hasDatabase && /^[ys]/i.test(await ask('Found DATABASE_URL. Keep conversations, rules and audit in that Postgres? [Y/n] ', 'y'));

    // 3. Pacotes.
    const wanted = [`dolfinhos@^${options.version}`, ...(postgres && !project.deps.pg ? ['pg'] : [])];

    const [command, args] = installCommand(project.pm, wanted);
    if (options.install) {
      say();
      say(`Installing: ${wanted.join(' ')}`);
      const go = await ask('Continue? [Y/n] ', 'y');
      if (!/^[ys]/i.test(go)) {
        say('Nothing was installed or changed.');
        return 1;
      }
      const code = await (options.run ?? runCommand)(command, args, project.dir);
      if (code !== 0) {
        say(`The installation failed (${command} exited with code ${code}). Your code was not changed.`);
        return 1;
      }
    }

    // 4. Arquivos.
    const configFile = join(project.dir, project.srcDir, 'dolfinhos.config.ts');
    const done: string[] = [];
    const todo: string[] = [];
    if (existsSync(configFile)) say(`${relative(project.dir, configFile)} already exists: kept.`);
    else {
      await writeFile(configFile, configSource({ appName: project.name, provider, postgres, globalPrefix: project.globalPrefix, port: project.port }));
      done.push(`created ${relative(project.dir, configFile)}`);
    }

    if (project.appModule) {
      const source = await readFile(project.appModule, 'utf8');
      const patched = patchAppModule(source, importPath(project.appModule, configFile));
      if (patched === 'already') say('The AppModule already registers DolfinhosModule.');
      else if (patched) {
        await writeFile(project.appModule, patched);
        done.push(`registered the module in ${relative(project.dir, project.appModule)}`);
      } else todo.push(`in your AppModule, add to imports: DolfinhosModule.forRoot(dolfinhosConfig) (from 'dolfinhos/nestjs' and '${importPath(project.appModule, configFile)}').`);
    } else todo.push(`${project.srcDir}/app.module.ts not found. In your root module, add to imports: DolfinhosModule.forRoot(dolfinhosConfig).`);

    const additions = envAdditions(env, { [provider.env]: key });
    if (additions) {
      await writeFile(envFile, env + additions);
      done.push(key ? 'saved the key in .env' : `left ${provider.env}= in .env for you to fill in`);
    }
    if (!key) todo.push(`fill in ${provider.env} in .env (create the key at ${provider.keysAt}).`);

    const gitignoreFile = join(project.dir, '.gitignore');
    const gitignore = existsSync(gitignoreFile) ? await readFile(gitignoreFile, 'utf8') : '';
    if (!ignoresEnv(gitignore)) {
      await writeFile(gitignoreFile, `${gitignore}${gitignore && !gitignore.endsWith('\n') ? '\n' : ''}.env\n`);
      done.push('added .env to .gitignore');
    }

    say();
    if (done.length) say(`Done: ${done.join('; ')}.`);
    for (const item of todo) say(`Still to do: ${item}`);
    const endpoint = `http://localhost:${project.port}/${project.globalPrefix ? `${project.globalPrefix}/` : ''}dolfinhos`;
    const custom = endpoint !== 'http://localhost:3000/dolfinhos';
    say();
    say('Next:');
    say(`  1. Start your application (${project.pm === 'npm' ? 'npm run' : project.pm} start:dev).`);
    say(`  2. Open ${endpoint}/studio, signed in to your application.`);
    say(`     Using token login (Bearer)? Open ${endpoint}/studio#token=<your token>.`);
    say(`  3. If something doesn't work: npx dolfinhos doctor${custom ? ` --url ${endpoint}` : ''} --token <your token>`);
    if (!postgres) say('Data stays in memory until you set up Postgres (see the comment in dolfinhos.config.ts).');
    return 0;
  } finally {
    rl?.close();
  }
}
