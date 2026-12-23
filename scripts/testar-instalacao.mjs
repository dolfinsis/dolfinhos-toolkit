// Instala os pacotes prontos (npm, Python e Java) em aplicações de verdade e roda uma conversa em cada uma.
// Pega o que os testes do repositório não veem: conflito de versão, tipo que sumiu, arquivo que não foi no pacote.
// Uso, depois do build: pnpm test:instalacao [--so npm,python,java]
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = join(root, 'tests/instalacao');
const LANGUAGES = ['npm', 'python', 'java'];
const NODES = ['20', '22', '24'];
/** Quantas aplicações ao mesmo tempo. */
const PARALLEL = 3;

const { values } = parseArgs({ options: { so: { type: 'string' } } });
const only = values.so?.split(',') ?? LANGUAGES;
const unknown = only.filter((l) => !LANGUAGES.includes(l));
if (unknown.length) throw new Error(`--so aceita ${LANGUAGES.join(', ')}; recebi ${unknown.join(', ')}.`);

const mvn = process.env.MVN ?? 'mvn';
const work = await mkdtemp(join(tmpdir(), 'dolfinhos-instalacao-'));

/** Roda e devolve a saída; se falhar, o erro traz o fim dela. */
function run(command, args, { cwd = root, env = {}, minutes = 5 } = {}) {
  return new Promise((ok, fail) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, shell: process.platform === 'win32', timeout: minutes * 60_000 });
    let out = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (out += chunk));
    child.on('error', (error) => fail(error.code === 'ENOENT' ? new Error(`Não achei "${command}". Instale-o ou rode sem essa linguagem (--so).`) : error));
    child.on('close', (code, signal) => (code === 0 ? ok(out) : fail(new Error(`${command} ${args.join(' ')} saiu com ${code ?? signal}\n${out.slice(-4000)}`))));
  });
}
// O pnpm que chamou este script: pelo npx, o `pnpm` do PATH não é um executável que o Node saiba abrir.
const pnpmPath = /pnpm[^/\\]*$/.test(process.env.npm_execpath ?? '') ? process.env.npm_execpath : 'pnpm';
const pnpm = (cwd, ...args) => (/\.[cm]?js$/.test(pnpmPath) ? run(process.execPath, [pnpmPath, ...args], { cwd }) : run(pnpmPath, args, { cwd }));
const npm = (cwd, ...args) => run('npm', [...args, '--no-audit', '--no-fund', '--ignore-scripts'], { cwd });
const bin = (cwd, name, ...args) => run(process.execPath, [join(cwd, 'node_modules', name), ...args], { cwd });

// --- npm ---------------------------------------------------------------------

async function prepareNpm() {
  const info = JSON.parse(await readFile(join(root, 'packages/dolfinhos/package.json'), 'utf8'));
  await pnpm(join(root, 'packages/dolfinhos'), 'pack', '--pack-destination', work);
  const tarball = join(work, `${info.name}-${info.version}.tgz`);
  // Um Node de cada versão, do próprio npm, sem mexer no da máquina.
  const nodes = Object.fromEntries(
    await Promise.all(
      NODES.map(async (version) => {
        const dir = join(work, `node-${version}`);
        const name = `node-${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`;
        await mkdir(dir);
        await npm(dir, 'install', '--prefix', dir, `${name}@${version}`);
        return [version, join(dir, 'node_modules', name, 'bin', process.platform === 'win32' ? 'node.exe' : 'node')];
      }),
    ),
  );
  return { tarball, nodes };
}

/** Copia a aplicação e instala como uma pessoa faria: primeiro o que ela já tinha, depois o Dolfinhos. */
async function app(name, tarball, { install = npm } = {}) {
  const dir = join(work, name);
  await cp(join(fixtures, name), dir, { recursive: true });
  await install(dir, 'install');
  if (tarball) await install(dir, 'install', tarball);
  return dir;
}

function nestApp(name, { jest = false } = {}) {
  return async ({ tarball, nodes }) => {
    const dir = await app(name, tarball);
    await cp(join(fixtures, 'comum'), dir, { recursive: true });
    await bin(dir, 'typescript/bin/tsc');
    for (const node of Object.values(nodes)) await run(node, [join(dir, 'dist/main.js')], { cwd: dir, minutes: 1 });
    if (jest) await bin(dir, 'jest/bin/jest.js', '--forceExit');
  };
}

const npmJobs = {
  'NestJS 11 com zod 3 e AI SDK 5': nestApp('nest11-zod3'),
  'NestJS 11 com class-validator e Jest': nestApp('nest11-class-validator', { jest: true }),
  'NestJS 12 em ESM': nestApp('nest12-esm'),
  'npx dolfinhos init com pnpm e Postgres': async ({ tarball }) => {
    const install = (dir, _, ...packages) => pnpm(dir, packages.length ? 'add' : 'install', ...packages, '--ignore-scripts', '--ignore-workspace');
    const dir = await app('nest-init', tarball, { install });
    await bin(dir, 'dolfinhos/dist/cli.js', 'init', '--yes', '--skip-install', '--provider', 'anthropic');
    await bin(dir, 'typescript/bin/tsc');
    await run(process.execPath, ['-e', "require('reflect-metadata'); if (!require('./dist/app.module').AppModule) process.exit(1)"], { cwd: dir });
  },
  'React com Vite': async ({ tarball }) => {
    const dir = await app('react-vite', tarball);
    await bin(dir, 'typescript/bin/tsc');
    await bin(dir, 'vite/bin/vite.js', 'build');
    const assets = join(dir, 'dist/assets');
    for (const file of await readdir(assets)) {
      if (/api\.(anthropic|openai|deepseek)\.com/.test(await readFile(join(assets, file), 'utf8'))) throw new Error(`O código de IA do servidor foi parar no site (${file}).`);
    }
  },
  'Next.js': async ({ tarball }) => {
    const dir = await app('next', tarball);
    await run(process.execPath, [join(dir, 'node_modules/next/dist/bin/next'), 'build'], { cwd: dir, env: { NEXT_TELEMETRY_DISABLED: '1' } });
  },
};

// --- Python --------------------------------------------------------------------

async function preparePython() {
  await run('uv', ['build', '--wheel', '--out-dir', join(work, 'wheel')], { cwd: join(root, 'python') });
  const wheel = (await readdir(join(work, 'wheel'))).find((name) => name.endsWith('.whl'));
  // Os testes ficam longe do código-fonte: só o pacote instalado pode atendê-los.
  await cp(join(root, 'python/tests'), join(work, 'python-testes'), { recursive: true, filter: (path) => !path.includes('__pycache__') });
  return { wheel: join(work, 'wheel', wheel) };
}

const pythonApp = (version, ...packages) => async ({ wheel }) => {
  const dir = join(work, `python-${version}`);
  const python = join(dir, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  await run('uv', ['venv', '--python', version, dir]);
  await run('uv', ['pip', 'install', '--python', python, wheel, 'pytest', 'uvicorn', ...packages]);
  await run(python, ['-m', 'pytest', '-q', '-p', 'no:cacheprovider', join(work, 'python-testes')], { cwd: dir });
};

const pythonJobs = {
  // As versões mais antigas que o pyproject.toml aceita e as mais novas.
  'FastAPI 0.115 em Python 3.10': pythonApp('3.10', 'fastapi==0.115.0', 'httpx==0.27.0'),
  'FastAPI atual em Python 3.14': pythonApp('3.14'),
};

// --- Java ------------------------------------------------------------------------

/** Um repositório Maven só deste teste, por cima do da máquina: nada é instalado em ~/.m2. */
async function mavenArgs(repo) {
  const local = (await run(mvn, ['-q', 'help:evaluate', '-Dexpression=settings.localRepository', '-DforceStdout'])).trim().split('\n').at(-1);
  return ['-B', `-Dmaven.repo.local=${repo}`, `-Dmaven.repo.local.tail=${local}`];
}

async function prepareJava() {
  const args = await mavenArgs(join(work, 'm2'));
  const project = join(work, 'java-starter');
  await cp(join(root, 'java'), project, { recursive: true, filter: (path) => !path.startsWith(join(root, 'java/target')) });
  await run(mvn, [...args, 'install', '-DskipTests'], { cwd: project });
  const pom = await readFile(join(root, 'java/pom.xml'), 'utf8');
  const all = (tag) => [...pom.matchAll(new RegExp(`<${tag}>([\\d.]+)</${tag}>`, 'g'))].map((m) => m[1]);
  return { args, version: pom.match(/<artifactId>dolfinhos-spring-boot-starter<\/artifactId>\s*<version>(.+)<\/version>/)[1], boot: all('spring-boot.version'), springdoc: all('springdoc.version') };
}

const javaApp = (index, port) => async ({ args, version, boot, springdoc }) => {
  const dir = join(work, `java-${index}`);
  await cp(join(fixtures, 'java'), dir, { recursive: true });
  const testes = join(dir, 'testes');
  await cp(join(root, 'java/src/test/java'), testes, { recursive: true });
  const out = await run(mvn, [...args, 'test', `-Dstarter.version=${version}`, `-Dstarter.testes=${testes}`, `-Dspring-boot.version=${boot[index]}`, `-Dspringdoc.version=${springdoc[index]}`, `-Dporta=${port}`], { cwd: dir });
  if (!/Tests run: [1-9]/.test(out)) throw new Error(`O Maven terminou sem rodar teste nenhum.\n${out.slice(-2000)}`);
};

const javaJobs = { 'Spring Boot 3': javaApp(0, 18431), 'Spring Boot 4': javaApp(1, 18432) };

// --- execução ----------------------------------------------------------------------

const failures = [];
const report = (name, started, error) => {
  console.log(`${error ? '✗' : '✓'} ${name} (${Math.round((Date.now() - started) / 1000)}s)`);
  if (error) failures.push({ name, error });
};

async function prepare(language, fn) {
  const started = Date.now();
  try {
    return await fn();
  } catch (error) {
    report(`${language}: preparar o pacote`, started, error);
    return null;
  }
}

if (only.includes('python') || only.includes('java')) await run(process.execPath, [join(root, 'scripts/build-engine.mjs')]);
const queue = [];
await Promise.all(
  [
    ['npm', prepareNpm, npmJobs],
    ['python', preparePython, pythonJobs],
    ['java', prepareJava, javaJobs],
  ]
    .filter(([language]) => only.includes(language))
    .map(async ([language, setup, jobs]) => {
      const context = await prepare(language, setup);
      if (context) for (const [name, job] of Object.entries(jobs)) queue.push({ name, job: () => job(context) });
    }),
);
await Promise.all(
  Array.from({ length: PARALLEL }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const started = Date.now();
      await next.job().then(
        () => report(next.name, started),
        (error) => report(next.name, started, error),
      );
    }
  }),
);

for (const { name, error } of failures) console.error(`\n--- ${name}\n${error.message}`);
if (failures.length) {
  console.error(`\n${failures.length} falharam. As aplicações ficaram em ${work} para você olhar.`);
  process.exit(1);
}
await rm(work, { recursive: true, force: true });
console.log(`\nInstalação conferida: ${only.join(', ')}.`);
