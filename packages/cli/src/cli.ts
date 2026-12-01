import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { generate } from './generate.js';
import { NEST_CONFIG_TEMPLATE } from './templates.js';

const HELP = `Dolfinhos: camada de IA para a sua aplicação.

Uso:
  dolfinhos init [--out src/dolfinhos.config.ts]
      Cria o arquivo de configuração (NestJS) para você ajustar.

  dolfinhos generate --url http://localhost:3000/dolfinhos --token <token de admin> [--out dolfinhos.capabilities.json] [--all]
      Pergunta à aplicação rodando quais ações ela tem e escreve títulos e
      descrições para as que faltam no arquivo. Revise e versione o arquivo.
      O token também pode vir de DOLFINHOS_TOKEN.
`;

async function main(argv: string[]) {
  // `dolfinhos --help` não tem comando: tudo é opção.
  const [command, ...rest] = argv[0]?.startsWith('-') ? ['help', ...argv] : argv;
  const { values } = parseArgs({
    args: rest,
    options: {
      url: { type: 'string' },
      token: { type: 'string' },
      out: { type: 'string' },
      all: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (!command || values.help || command === 'help') {
    console.log(HELP);
    return 0;
  }

  if (command === 'init') {
    const out = resolve(values.out ?? 'src/dolfinhos.config.ts');
    if (existsSync(out)) {
      console.error(`Já existe ${out}. Nada foi alterado.`);
      return 1;
    }
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, NEST_CONFIG_TEMPLATE);
    console.log(`Criado ${out}.

Próximos passos:
  1. Instale: npm i @dolfinhos/core @dolfinhos/server @dolfinhos/nestjs @dolfinhos/db-postgres ai zod
     e o provedor do modelo (ex.: @ai-sdk/openai, @ai-sdk/deepseek).
  2. Ajuste o arquivo (como ler o usuário da requisição, modelo, políticas).
  3. No AppModule: imports: [DolfinhosModule.forRoot(dolfinhosConfig)].
  4. Suba a aplicação e rode: dolfinhos generate --url http://localhost:3000/dolfinhos --token <token de admin>`);
    return 0;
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
    const result = await generate({ url, token, current, all: values.all, log: (line) => console.log(line) });
    await writeFile(out, `${JSON.stringify(result.catalog, null, 2)}\n`);
    console.log(`\n${result.added.length} descritas, gravado em ${out}.`);
    if (result.failed.length) console.log(`Sem descrição (rode de novo): ${result.failed.join(', ')}`);
    if (result.obsolete.length) console.log(`No arquivo, mas não existem mais na aplicação: ${result.obsolete.join(', ')}`);
    console.log('Revise o arquivo: ajuste títulos, tipos e riscos, ou use "ignore": true para esconder uma ação da IA.');
    return 0;
  }

  console.error(`Comando desconhecido: ${command}\n`);
  console.log(HELP);
  return 1;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
