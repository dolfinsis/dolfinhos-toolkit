import { existsSync, statSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { nextRoutes, openApiFromRoutes, type RouteOverride } from '@dolfinhos/connectors';
import { caseFileName, recordEval, runEvals, type EvalCaseFile } from './eval.js';
import { checkCatalog, generate } from './generate.js';
import { doctor } from './doctor.js';
import { init } from './init.js';
import { checkRules, parseRuleCases, recordRules } from './rules.js';

const HELP = `Dolfinhos: an AI assistant for the application you already have.

Usage:
  dolfinhos init [folder] [--provider deepseek|anthropic|openai] [--yes] [--skip-install]
      Installs and configures Dolfinhos in a NestJS application: asks for the
      model and the key, installs the package with the project's package
      manager, creates src/dolfinhos.config.ts, registers the module in the
      AppModule and saves the key in .env. The Studio is then at
      /dolfinhos/studio.

  dolfinhos doctor [--url http://localhost:3000/dolfinhos] --token <admin token> [--cookie "..."] [--skip-model]
      With the application running, checks the Studio, the login, the actions
      it found and a short answer from the model. For each problem, says what
      to change. The token can also come from DOLFINHOS_TOKEN.

  dolfinhos generate --url http://localhost:3000/dolfinhos --token <admin token> [--out dolfinhos.capabilities.json] [--all]
      Asks the running application which actions it has and writes titles and
      descriptions for the ones missing from the file, marked with
      "reviewed": false. Review them, delete the mark from what you checked
      and commit the file. The token can also come from DOLFINHOS_TOKEN.

  dolfinhos generate --check --url <...> --token <...> [--out dolfinhos.capabilities.json]
      For CI: exits with code 1 if the file is missing descriptions or has
      entries for actions that no longer exist. Warns, without failing, about
      the ones nobody reviewed. Doesn't call the AI or write anything.

  dolfinhos eval record --url <...> --token <...> --session <id> [--name "cancel paid order"] [--out evals/<name>.json]
      Records a conversation as an evaluation case: what the AI answered, the
      result of each action and what happened to it. The outputs of the
      actions go into the file (keys are removed), so review it before you
      commit: it may contain customer data.

  dolfinhos eval run --url <...> --token <...> [folder or files; default: evals]
      Replays the cases on the application as it is now, without calling the
      AI or really running anything, and shows what changed (a rule that now
      blocks, a parameter that changed, an action that is gone). Exits with
      code 1 if any case changed: use it in CI after changing rules, tools or
      operators.

  dolfinhos rules record --url <...> --token <...> --roles ADMIN,SALES [file; default: dolfinhos.rules.json]
      Writes what the rules answer today for each action and role: runs on
      its own (auto), asks for approval (ask) or is forbidden (deny). Add by
      hand the cases that depend on the data, the channel or a bot:
      { "capability": "deals_create", "role": "SALES",
        "input": { "dados": { "value": 50000 } }, "expect": "ask" }
      Running it again keeps your cases and updates every answer.

  dolfinhos rules check --url <...> --token <...> [file; default: dolfinhos.rules.json]
      For CI: exits with code 1 if any answer changed. Doesn't call the AI or
      run any action.

  dolfinhos openapi --next app [--name "My application"] [--server https://app.example.com] [--routes dolfinhos.routes.json] [--out dolfinhos-openapi.json]
      Next.js (App Router): reads app/**/route.ts and writes the OpenAPI
      document that the separate Dolfinhos server uses (APP_OPENAPI_URL).
      Adjust routes in the --routes file: { "POST /api/orders/:id/cancel":
      { "summary": "Cancel an order", "risk": "high" } } or { "ignore": true }.
      Express and Fastify: use expressRoutes/fastifyRoutes from dolfinhos.
`;

async function main(argv: string[]) {
  // `dolfinhos --help` não tem comando: tudo é opção.
  const [command, ...rest] = argv[0]?.startsWith('-') ? ['help', ...argv] : argv;
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      session: { type: 'string' },
      roles: { type: 'string' },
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
      console.error('Pass --url and --token (or DOLFINHOS_TOKEN).\n');
      console.log(HELP);
      return 1;
    }
    const out = resolve(values.out ?? 'dolfinhos.capabilities.json');
    const current = existsSync(out) ? (JSON.parse(await readFile(out, 'utf8')) as Record<string, Record<string, unknown>>) : {};
    if (values.check) {
      const { missing, obsolete, unreviewed } = await checkCatalog({ url, token, current });
      if (missing.length) console.log(`No description in ${out}: ${missing.join(', ')}`);
      if (obsolete.length) console.log(`In the file, but no longer in the application: ${obsolete.join(', ')}`);
      if (unreviewed.length) console.log(`Warning: written by the AI and not reviewed: ${unreviewed.join(', ')}`);
      if (missing.length || obsolete.length) {
        console.log('Run "dolfinhos generate", delete the entries that no longer exist and commit the file.');
        return 1;
      }
      console.log(`${out} is up to date with the application.`);
      return 0;
    }
    const result = await generate({ url, token, current, all: values.all, log: (line) => console.log(line) });
    await writeFile(out, `${JSON.stringify(result.catalog, null, 2)}\n`);
    console.log(`\n${result.added.length} described, saved to ${out}.`);
    if (result.failed.length) console.log(`No description (run it again): ${result.failed.join(', ')}`);
    if (result.obsolete.length) console.log(`In the file, but no longer in the application: ${result.obsolete.join(', ')}`);
    console.log('Review the file: adjust titles, kinds and risks, or use "ignore": true to hide an action from the AI. Delete "reviewed": false from what you checked.');
    return 0;
  }

  if (command === 'eval') {
    const [sub, ...paths] = positionals;
    const url = values.url;
    const token = values.token ?? process.env.DOLFINHOS_TOKEN;
    if ((sub !== 'record' && sub !== 'run') || !url || !token) {
      console.error(sub === 'record' || sub === 'run' ? 'Pass --url and --token (or DOLFINHOS_TOKEN).\n' : 'Use "dolfinhos eval record" or "dolfinhos eval run".\n');
      console.log(HELP);
      return 1;
    }
    if (sub === 'record') {
      if (!values.session) {
        console.error('Pass --session with the conversation id.');
        return 1;
      }
      const evalCase = await recordEval({ url, token, sessionId: values.session, ...(values.name ? { name: values.name } : {}) });
      const out = resolve(values.out ?? join('evals', caseFileName(evalCase.name)));
      if (existsSync(out)) {
        console.error(`${out} already exists. Use --out for another file.`);
        return 1;
      }
      await mkdir(dirname(out), { recursive: true });
      await writeFile(out, `${JSON.stringify(evalCase, null, 2)}\n`);
      console.log(`Case saved to ${out}.\nReview the file before you commit it: the outputs of the actions may contain customer data.`);
      return 0;
    }
    const files = await caseFiles(paths.length ? paths : ['evals']);
    if (!files.length) {
      console.error('No cases found. Record one with "dolfinhos eval record".');
      return 1;
    }
    const cases = await Promise.all(files.map(async (f) => JSON.parse(await readFile(f, 'utf8')) as EvalCaseFile));
    const { reports, failed } = await runEvals({ url, token, cases, log: (line) => console.log(line) });
    console.log(`\n${reports.length - failed} of ${reports.length} cases match the recording.`);
    if (failed) console.log('If the change was intended, record the case again.');
    return failed ? 1 : 0;
  }

  if (command === 'rules') {
    const [sub, path = 'dolfinhos.rules.json'] = positionals;
    const url = values.url;
    const token = values.token ?? process.env.DOLFINHOS_TOKEN;
    const roles = (values.roles ?? '').split(',').map((r) => r.trim()).filter(Boolean);
    const problem =
      sub !== 'record' && sub !== 'check'
        ? 'Use "dolfinhos rules record" or "dolfinhos rules check".'
        : !url || !token
          ? 'Pass --url and --token (or DOLFINHOS_TOKEN).'
          : sub === 'record' && !roles.length
            ? 'Pass --roles with your application roles (e.g. --roles ADMIN,SALES).'
            : null;
    if (problem || !url || !token) {
      console.error(`${problem}\n`);
      console.log(HELP);
      return 1;
    }
    const file = resolve(path);
    const cases = existsSync(file) ? parseRuleCases(await readFile(file, 'utf8'), file) : [];
    if (sub === 'record') {
      const result = await recordRules({ url, token, cases, roles });
      await writeFile(file, `[\n${result.cases.map((c) => `  ${JSON.stringify(c)}`).join(',\n')}\n]\n`);
      console.log(`${result.cases.length} cases in ${file}.`);
      if (result.removed.length) console.log(`Removed, because the action no longer exists: ${result.removed.join('; ')}`);
      console.log('Check that each answer is the one you want before you commit: the file pins what happens today, right or wrong.');
      return 0;
    }
    if (!cases.length) {
      console.error(`No cases in ${file}. Record them with "dolfinhos rules record".`);
      return 1;
    }
    const { failed, uncovered } = await checkRules({ url, token, cases, log: (line) => console.log(line) });
    console.log(`${cases.length - failed} of ${cases.length} cases as expected.`);
    if (uncovered.length) console.log(`Warning: actions with no case in the file: ${uncovered.join(', ')}`);
    if (failed) console.log('If the change was intended, run "dolfinhos rules record" and commit the file.');
    return failed ? 1 : 0;
  }

  if (command === 'openapi') {
    if (!values.next) {
      console.error('Pass --next with the Next.js app folder (e.g. --next app or --next src/app).\n');
      console.log(HELP);
      return 1;
    }
    const appDir = resolve(values.next);
    if (!existsSync(appDir) || !statSync(appDir).isDirectory()) {
      console.error(`Folder not found: ${appDir}`);
      return 1;
    }
    const routesFile = resolve(values.routes ?? 'dolfinhos.routes.json');
    const overrides = existsSync(routesFile) ? (JSON.parse(await readFile(routesFile, 'utf8')) as Record<string, RouteOverride>) : undefined;
    if (values.routes && !overrides) {
      console.error(`File not found: ${routesFile}`);
      return 1;
    }
    const warn = (line: string) => console.log(`Warning: ${line}`);
    const spec = openApiFromRoutes(await nextRoutes(appDir, warn), {
      title: values.name ?? basename(process.cwd()),
      ...(values.server ? { serverUrl: values.server } : {}),
      ...(overrides ? { routes: overrides } : {}),
      warn,
    });
    const out = resolve(values.out ?? 'dolfinhos-openapi.json');
    await writeFile(out, `${JSON.stringify(spec, null, 2)}\n`);
    const count = Object.values(spec.paths as Record<string, object>).reduce((n, ops) => n + Object.keys(ops).length, 0);
    console.log(`${count} routes in ${out}.`);
    console.log('Review the file and serve it from a route protected by the service token (see isServiceRequest in the getting started guide).');
    return 0;
  }

  console.error(`Unknown command: ${command}\n`);
  console.log(HELP);
  return 1;
}

/** Versão deste pacote: o init instala os outros na mesma linha. */
async function ownVersion() {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  return pkg.version;
}

/** Arquivos .json das pastas e arquivos informados, em ordem. */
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
