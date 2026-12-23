type Entry = Record<string, unknown>;
type Catalog = Record<string, Entry>;

export interface GenerateOptions {
  /** Endereço das rotas do Dolfinhos na aplicação (ex.: http://localhost:3000/dolfinhos). */
  url: string;
  /** Token de um administrador da aplicação. */
  token: string;
  /** Catálogo atual (o arquivo), preservado: só o que falta é gerado. */
  current: Catalog;
  /** Regera também as já documentadas. */
  all?: boolean;
  fetch?: typeof fetch;
  log?: (line: string) => void;
}

export interface GenerateResult {
  catalog: Catalog;
  added: string[];
  /** Entradas do arquivo que não existem mais na aplicação (mantidas, para revisar). */
  obsolete: string[];
  failed: string[];
}

export async function request(fetchImpl: typeof fetch, url: string, token: string, init: RequestInit = {}) {
  const res = await fetchImpl(url, { ...init, headers: { authorization: token.startsWith('Bearer ') ? token : `Bearer ${token}`, 'content-type': 'application/json' } });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const message = (body as { error?: { message?: string } } | null)?.error?.message ?? `HTTP ${res.status}`;
    throw new Error(`${init.method ?? 'GET'} ${url}: ${message}`);
  }
  return body;
}

/**
 * Lê as capacidades que a aplicação descobriu e pede descrições só para as
 * que ainda não estão no arquivo. O que o time escreveu à mão nunca é
 * sobrescrito (a não ser com `all`).
 */
export async function generate(options: GenerateOptions): Promise<GenerateResult> {
  const fetchImpl = options.fetch ?? fetch;
  const log = options.log ?? (() => {});
  const base = options.url.replace(/\/$/, '');

  const names = await routeCapabilities(fetchImpl, base, options.token);
  const missing = options.all ? names : names.filter((n) => !options.current[n]);
  log(`${names.length} actions in the application; ${missing.length} to describe.`);

  const catalog: Catalog = { ...options.current };
  const added: string[] = [];
  for (let i = 0; i < missing.length; i += 40) {
    const chunk = missing.slice(i, i + 40);
    const described = (await request(fetchImpl, `${base}/capabilities/describe`, options.token, { method: 'POST', body: JSON.stringify({ names: chunk }) })) as Catalog;
    for (const [name, entry] of Object.entries(described)) {
      // Com --all, só o texto é regerado: o que o time revisou (tipo, risco, entidade, tags, ignore, regras, efeitos, exemplos) continua valendo.
      catalog[name] = options.all ? { ...entry, ...pick(options.current[name], ['ignore', 'tags', 'kind', 'risk', 'entity', 'rules', 'effects', 'examples']) } : entry;
      added.push(name);
    }
    log(`  ${Math.min(i + 40, missing.length)}/${missing.length}`);
  }

  const sorted = Object.fromEntries(Object.entries(catalog).sort(([a], [b]) => a.localeCompare(b)));
  return {
    catalog: sorted,
    added,
    obsolete: Object.keys(options.current).filter((n) => !names.includes(n)),
    failed: missing.filter((n) => !added.includes(n)),
  };
}

/** Só as ações que vêm de rotas: as escritas no código (`lembrar`, `quadro_ver`, `defineTool`) já têm descrição e não entram no arquivo. */
async function routeCapabilities(fetchImpl: typeof fetch, base: string, token: string) {
  const listed = (await request(fetchImpl, `${base}/capabilities`, token)) as Array<{ name: string; http?: string }>;
  return listed.filter((c) => c.http).map((c) => c.name);
}

function pick(entry: Entry | undefined, keys: string[]) {
  if (!entry) return {};
  return Object.fromEntries(keys.filter((k) => k in entry).map((k) => [k, entry[k]]));
}

export interface CheckResult {
  /** Ações da aplicação sem título e descrição no arquivo. */
  missing: string[];
  /** Entradas do arquivo que não existem mais na aplicação. */
  obsolete: string[];
  /** Escritas pela IA e ainda não conferidas (`"reviewed": false` no arquivo). */
  unreviewed: string[];
}

/** Para o CI: compara o arquivo com as ações da aplicação, sem chamar a IA nem escrever nada. */
export async function checkCatalog(options: Pick<GenerateOptions, 'url' | 'token' | 'current' | 'fetch'>): Promise<CheckResult> {
  const base = options.url.replace(/\/$/, '');
  const names = await routeCapabilities(options.fetch ?? fetch, base, options.token);
  return {
    missing: names.filter((n) => !options.current[n]).sort(),
    obsolete: Object.keys(options.current).filter((n) => !names.includes(n)).sort(),
    unreviewed: names.filter((n) => options.current[n]?.reviewed === false).sort(),
  };
}
