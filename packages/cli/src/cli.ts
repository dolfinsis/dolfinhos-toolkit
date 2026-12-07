import { existsSync, statSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { nextRoutes, openApiFromRoutes, type RouteOverride } from '@dolfinhos/connectors';
import { caseFileName, recordEval, runEvals, type EvalCaseFile } from './eval.js';
import { checkCatalog, generate } from './generate.js';
import { doctor } from './doctor.js';
import { init } from './init.js';

const HELP = `Dolfinhos: camada de IA para a sua aplicação.

Uso:
  dolfinhos init [pasta] [--provider deepseek|anthropic|openai] [--yes] [--skip-install]
      Instala e configura o Dolfinhos numa aplicação NestJS: pergunta o
      modelo e a chave, instala os pacotes com o gerenciador do projeto,
      cria src/dolfinhos.config.ts, registra o módulo no AppModule e guarda
      a chave no .env. Depois, o Studio fica em /dolfinhos/studio.

  dolfinhos doctor [--url http://localhost:3000/dolfinhos] --token <token de admin> [--cookie "..."] [--skip-model]
      Com a aplicação no ar, confere o Studio, o login, as ações descobertas
      e uma resposta curta do modelo. Para cada problema, diz o que mudar.
      O token também pode vir de DOLFINHOS_TOKEN.

  dolfinhos generate --url http://localhost:3000/dolfinhos --token <token de admin> [--out dolfinhos.capabilities.json] [--all]
      Pergunta à aplicação rodando quais ações ela tem e escreve títulos e
      descrições para as que faltam no arquivo. Revise e versione o arquivo.
      O token também pode vir de DOLFINHOS_TOKEN.

  dolfinhos generate --check --url <...> --token <...> [--out dolfinhos.capabilities.json]
      Para o CI: sai com código 1 se há ações sem descrição no arquivo ou
      entradas de ações que não existem mais. Não chama a IA nem escreve.

  dolfinhos eval record --url <...> --token <...> --session <id> [--name "cancelar pedido pago"] [--out evals/<nome>.json]
      Grava uma conversa como caso de avaliação: o que a IA respondeu, o
      resultado de cada ação e o que aconteceu com cada uma. As saídas das
      ações vão no arquivo (chaves são tiradas): revise antes de versionar,
      pode haver dados de clientes.

  dolfinhos eval run --url <...> --token <...> [pasta ou arquivos; padrão: evals]
      Repete os casos na aplicação de agora, sem chamar a IA nem rodar nada
      de verdade, e mostra o que mudou (regra que passou a barrar, parâmetro
      que mudou, ação que sumiu). Sai com código 1 se algum caso mudou: use
      no CI depois de mexer em regras, ferramentas ou operadores.

  dolfinhos openapi --next app [--name "Minha aplicação"] [--server https://app.suaempresa.com.br] [--routes dolfinhos.routes.json] [--out dolfinhos-openapi.json]
      Next.js (App Router): lê os app/**/route.ts e escreve a especificação
      OpenAPI que o servidor separado do Dolfinhos usa (APP_OPENAPI_URL).
      Ajustes por rota no arquivo de --routes: { "POST /api/pedidos/:id/cancelar":
      { "summary": "Cancelar pedido", "risk": "high" } } ou { "ignore": true }.
      Express e Fastify: use expressRoutes/fastifyRoutes de @dolfinhos/connectors.
`;

async function main(argv: string[]) {
  // `dolfinhos --help` não tem comando: tudo é opção.
  const [command, ...rest] = argv[0]?.startsWith('-') ? ['help', ...argv] : argv;
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      session: { type: 'string' },
      name: { type: 'string' },
      url: { type: 'string' },
      token: { type: 'string' },
      out: { type: 'string' },
      all: { type: 'boolean', default: false },
      check: { type: 'boolean', default: false },
      next: { type: 'string' },
      server: { type: 'string' },
      routes: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
      yes: { type: 'boolean', short: 'y', default: false },
      provider: { type: 'string' },
      'skip-install': { type: 'boolean', default: false },
      cookie: { type: 'string' },
      'skip-model': { type: 'boolean', default: false },
    },
  });

  if (!command || values.help || command === 'help') {
    console.log(HELP);
    return 0;
  }

  if (command === 'init') {
    return init({
      dir: resolve(positionals[0] ?? '.'),
      yes: values.yes,
      install: !values['skip-install'],
      version: await ownVersion(),
      ...(values.provider ? { provider: values.provider } : {}),
    });
  }

  if (command === 'doctor') {
    return doctor({
      url: values.url ?? 'http://localhost:3000/dolfinhos',
      ...((values.token ?? process.env.DOLFINHOS_TOKEN) ? { token: (values.token ?? process.env.DOLFINHOS_TOKEN)! } : {}),
      ...(values.cookie ? { cookie: values.cookie } : {}),
      skipModel: values['skip-model'],
    });
  }

  if (command === 'generate') {
    const url = values.url;
    const token = values.token ?? process.env.DOLFINHOS_TOKEN;
    if (!url || !token) {
      console.error('Informe --url e --token (ou DOLFINHOS_TOKEN).\n');
      console.log(HELP);
      return 1;
    }
    const out = resolve(values.out ?? 'dolfinhos.capabilities.json');
    const current = existsSync(out) ? (JSON.parse(await readFile(out, 'utf8')) as Record<string, Record<string, unknown>>) : {};
    if (values.check) {
      const { missing, obsolete } = await checkCatalog({ url, token, current });
      if (missing.length) console.log(`Sem descrição em ${out}: ${missing.join(', ')}`);
      if (obsolete.length) console.log(`No arquivo, mas não existem mais na aplicação: ${obsolete.join(', ')}`);
      if (missing.length || obsolete.length) {
        console.log('Rode "dolfinhos generate" (e apague as obsoletas) e versione o arquivo.');
        return 1;
      }
      console.log(`${out} está em dia com a aplicação.`);
      return 0;
    }
    const result = await generate({ url, token, current, all: values.all, log: (line) => console.log(line) });
    await writeFile(out, `${JSON.stringify(result.catalog, null, 2)}\n`);
    console.log(`\n${result.added.length} descritas, gravado em ${out}.`);
    if (result.failed.length) console.log(`Sem descrição (rode de novo): ${result.failed.join(', ')}`);
    if (result.obsolete.length) console.log(`No arquivo, mas não existem mais na aplicação: ${result.obsolete.join(', ')}`);
    console.log('Revise o arquivo: ajuste títulos, tipos e riscos, ou use "ignore": true para esconder uma ação da IA.');
    return 0;
  }

  if (command === 'eval') {
    const [sub, ...paths] = positionals;
    const url = values.url;
    const token = values.token ?? process.env.DOLFINHOS_TOKEN;
    if ((sub !== 'record' && sub !== 'run') || !url || !token) {
      console.error(sub === 'record' || sub === 'run' ? 'Informe --url e --token (ou DOLFINHOS_TOKEN).\n' : 'Use "dolfinhos eval record" ou "dolfinhos eval run".\n');
      console.log(HELP);
      return 1;
    }
    if (sub === 'record') {
      if (!values.session) {
        console.error('Informe --session com o id da conversa.');
        return 1;
      }
      const evalCase = await recordEval({ url, token, sessionId: values.session, ...(values.name ? { name: values.name } : {}) });
      const out = resolve(values.out ?? join('evals', caseFileName(evalCase.name)));
      if (existsSync(out)) {
        console.error(`Já existe ${out}. Use --out para outro arquivo.`);
        return 1;
      }
      await mkdir(dirname(out), { recursive: true });
      await writeFile(out, `${JSON.stringify(evalCase, null, 2)}\n`);
      console.log(`Caso gravado em ${out}.\nRevise o arquivo antes de versionar: as saídas das ações podem ter dados de clientes.`);
      return 0;
    }
    const files = await caseFiles(paths.length ? paths : ['evals']);
    if (!files.length) {
      console.error('Nenhum caso encontrado. Grave um com "dolfinhos eval record".');
      return 1;
    }
    const cases = await Promise.all(files.map(async (f) => JSON.parse(await readFile(f, 'utf8')) as EvalCaseFile));
    const { reports, failed } = await runEvals({ url, token, cases, log: (line) => console.log(line) });
    console.log(`\n${reports.length - failed} de ${reports.length} casos iguais à gravação.`);
    if (failed) console.log('Se a mudança foi de propósito, grave o caso de novo.');
    return failed ? 1 : 0;
  }

  if (command === 'openapi') {
    if (!values.next) {
      console.error('Informe --next com a pasta app do Next.js (ex.: --next app ou --next src/app).\n');
      console.log(HELP);
      return 1;
    }
    const appDir = resolve(values.next);
    if (!existsSync(appDir) || !statSync(appDir).isDirectory()) {
      console.error(`Não achei a pasta ${appDir}.`);
      return 1;
    }
    const routesFile = resolve(values.routes ?? 'dolfinhos.routes.json');
    const overrides = existsSync(routesFile) ? (JSON.parse(await readFile(routesFile, 'utf8')) as Record<string, RouteOverride>) : undefined;
    if (values.routes && !overrides) {
      console.error(`Não achei ${routesFile}.`);
      return 1;
    }
    const warn = (line: string) => console.log(`Aviso: ${line}`);
    const spec = openApiFromRoutes(await nextRoutes(appDir, warn), {
      title: values.name ?? basename(process.cwd()),
      ...(values.server ? { serverUrl: values.server } : {}),
      ...(overrides ? { routes: overrides } : {}),
      warn,
    });
    const out = resolve(values.out ?? 'dolfinhos-openapi.json');
    await writeFile(out, `${JSON.stringify(spec, null, 2)}\n`);
    const count = Object.values(spec.paths as Record<string, object>).reduce((n, ops) => n + Object.keys(ops).length, 0);
    console.log(`${count} rotas em ${out}.`);
    console.log('Revise o arquivo e entregue-o numa rota protegida pelo token de serviço (veja isServiceRequest no README).');
    return 0;
  }

  console.error(`Comando desconhecido: ${command}\n`);
  console.log(HELP);
  return 1;
}

/** Arquivos .json das pastas e arquivos informados, em ordem. */
/** Versão deste pacote: o init instala os outros na mesma linha. */
async function ownVersion() {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  return pkg.version;
}

async function caseFiles(paths: string[]) {
  const files: string[] = [];
  for (const p of paths.map((x) => resolve(x))) {
    if (!existsSync(p)) continue;
    if (!statSync(p).isDirectory()) {
      if (p.endsWith('.json')) files.push(p);
    } else files.push(...(await readdir(p)).filter((f) => f.endsWith('.json')).sort().map((f) => join(p, f)));
  }
  return files;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
