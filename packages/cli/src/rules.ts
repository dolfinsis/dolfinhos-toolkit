import { request } from './generate.js';

/** Uma situação e o que as regras devem responder. */
export interface RuleCase {
  capability: string;
  role?: string;
  actorType?: 'user' | 'service';
  channel?: string;
  /** Dados da chamada, para regras que dependem deles. */
  input?: unknown;
  expect: string;
}

interface Outcome {
  outcome: string;
  rule?: string;
  reason?: string;
}

interface Options {
  /** Endereço das rotas do Dolfinhos na aplicação (ex.: http://localhost:3000/dolfinhos). */
  url: string;
  /** Token de um administrador da aplicação. */
  token: string;
  cases: RuleCase[];
  fetch?: typeof fetch;
}

const LABELS: Record<string, string> = {
  auto: 'runs on its own',
  ask: 'asks for approval',
  deny: 'is forbidden',
  invalid: 'no longer accepts this data',
  missing: 'does not exist',
  error: 'failed to decide',
};
const label = (outcome: string) => LABELS[outcome] ?? outcome;

/** "negocios_excluir (VENDEDOR)" */
const describe = (c: RuleCase) => {
  const who = [c.role, c.actorType, c.channel].filter(Boolean).join(', ');
  return `${c.capability}${who ? ` (${who})` : ''}${c.input !== undefined ? ` with ${JSON.stringify(c.input).slice(0, 80)}` : ''}`;
};

async function outcomesOf({ url, token, cases, fetch: doFetch = fetch }: Options): Promise<Outcome[]> {
  const base = url.replace(/\/$/, '');
  const outcomes: Outcome[] = [];
  for (let i = 0; i < cases.length; i += 100) {
    const chunk = cases.slice(i, i + 100).map(({ expect: _, ...c }) => c);
    outcomes.push(...((await request(doFetch, `${base}/rules/check`, token, { method: 'POST', body: JSON.stringify({ cases: chunk }) })) as Outcome[]));
  }
  if (outcomes.length !== cases.length) throw new Error('The application did not answer every case.');
  return outcomes;
}

async function capabilitiesOf({ url, token, fetch: doFetch = fetch }: Options) {
  return ((await request(doFetch, `${url.replace(/\/$/, '')}/capabilities`, token)) as Array<{ name: string }>).map((c) => c.name);
}

/** Compara cada caso com o que as regras de agora respondem. */
export async function checkRules(options: Options & { log?: (line: string) => void }) {
  const log = options.log ?? (() => {});
  const outcomes = await outcomesOf(options);
  let failed = 0;
  options.cases.forEach((c, i) => {
    const now = outcomes[i]!;
    if (now.outcome === c.expect) return;
    failed++;
    log(`CHANGED ${describe(c)}: was "${label(c.expect)}", now "${label(now.outcome)}"${now.rule ? ` [${now.rule}]` : ''}${now.reason ? `. ${now.reason}` : ''}`);
  });
  const listed = await capabilitiesOf(options);
  const covered = new Set(options.cases.map((c) => c.capability));
  return { failed, uncovered: listed.filter((name) => !covered.has(name)) };
}

/**
 * Fixa o comportamento de agora: atualiza os casos que já existem (inclusive
 * os escritos à mão) e acrescenta cada ação com cada papel, sem dados.
 */
export async function recordRules(options: Options & { roles: string[] }) {
  const listed = await capabilitiesOf(options);
  const plain = (c: RuleCase) => c.input === undefined && !c.actorType && !c.channel;
  const have = new Set(options.cases.filter(plain).map((c) => JSON.stringify([c.capability, c.role])));
  const cases = [
    ...options.cases,
    ...listed.flatMap((name) => options.roles.filter((role) => !have.has(JSON.stringify([name, role]))).map((role): RuleCase => ({ capability: name, role, expect: '' }))),
  ];
  const outcomes = await outcomesOf({ ...options, cases });
  const now = cases.map((c, i) => ({ ...c, expect: outcomes[i]!.outcome }));
  return {
    cases: now.filter((c) => c.expect !== 'missing').sort((a, b) => a.capability.localeCompare(b.capability)),
    removed: now.filter((c) => c.expect === 'missing').map(describe),
  };
}

/** O arquivo de casos, com um erro claro se alguém o editou errado. */
export function parseRuleCases(text: string, file: string): RuleCase[] {
  const cases = JSON.parse(text) as unknown;
  if (!Array.isArray(cases)) throw new Error(`${file} must be a list of cases.`);
  cases.forEach((c, i) => {
    if (typeof c?.capability !== 'string' || !Object.hasOwn(LABELS, c.expect)) {
      throw new Error(`${file}, case ${i + 1}: "capability" and "expect" are required (${Object.keys(LABELS).join(', ')}).`);
    }
  });
  return cases as RuleCase[];
}
