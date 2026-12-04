import { request } from './generate.js';

/** O caso como a aplicação devolve (o CLI só guarda e reenvia). */
export type EvalCaseFile = { name: string } & Record<string, unknown>;

interface EvalDifference {
  tool: string;
  expected: string | null;
  actual: string | null;
}

export interface EvalRunReport {
  name: string;
  passed: boolean;
  differences: EvalDifference[];
}

interface Connection {
  /** Endereço das rotas do Dolfinhos na aplicação (ex.: http://localhost:3000/dolfinhos). */
  url: string;
  /** Token de um administrador da aplicação. */
  token: string;
  fetch?: typeof fetch;
}

const OUTCOMES: Record<string, string> = {
  ran: 'rodou',
  asked: 'pediu aprovação',
  denied: 'barrada por regra ou limite',
  invalid: 'parâmetros não valem mais',
  missing: 'ferramenta indisponível',
  error: 'falhou',
  rejected: 'recusada',
};

const label = (outcome: string | null) => (outcome === null ? 'não aconteceu' : (OUTCOMES[outcome] ?? outcome));

/** Grava uma conversa da aplicação como caso de avaliação. */
export async function recordEval(options: Connection & { sessionId: string; name?: string }): Promise<EvalCaseFile> {
  const base = options.url.replace(/\/$/, '');
  const body = { sessionId: options.sessionId, ...(options.name ? { name: options.name } : {}) };
  return (await request(options.fetch ?? fetch, `${base}/evals/record`, options.token, { method: 'POST', body: JSON.stringify(body) })) as EvalCaseFile;
}

/** Repete cada caso na aplicação de agora e diz o que mudou. */
export async function runEvals(options: Connection & { cases: EvalCaseFile[]; log?: (line: string) => void }) {
  const base = options.url.replace(/\/$/, '');
  const log = options.log ?? (() => {});
  const reports: EvalRunReport[] = [];
  for (const evalCase of options.cases) {
    const report = (await request(options.fetch ?? fetch, `${base}/evals/run`, options.token, { method: 'POST', body: JSON.stringify(evalCase) })) as EvalRunReport;
    reports.push(report);
    log(`${report.passed ? 'ok   ' : 'MUDOU'} ${report.name}`);
    for (const d of report.differences) log(`        ${d.tool}: antes ${label(d.expected)}, agora ${label(d.actual)}`);
  }
  return { reports, failed: reports.filter((r) => !r.passed).length };
}

/** Nome de arquivo seguro a partir do nome do caso. */
export function caseFileName(name: string) {
  const slug = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${slug || 'caso'}.json`;
}
