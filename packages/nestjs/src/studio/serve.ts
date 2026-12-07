import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { STUDIO_ASSETS, STUDIO_FILES, STUDIO_HEADERS, studioBuilt, studioHtml } from './page.js';

export interface StudioOptions {
  /** Onde a página fica, sem o prefixo global. Padrão: `<path>/studio` (ex.: `dolfinhos/studio`). */
  path?: string;
  /** Nome da aplicação no título e nas mensagens. Padrão: `name` do package.json. */
  appName?: string;
  /** Link "Voltar para a aplicação" nas telas de login vencido. */
  appUrl?: string;
}

const trim = (path: string) => path.replace(/^\/+|\/+$/g, '');

/** Caminhos que o middleware atende (relativos ao prefixo global, como o `forRoutes` espera). */
export function studioRoutes(studioPath: string) {
  const base = trim(studioPath);
  return [base, ...Object.keys(STUDIO_FILES).map((file) => `${base}/assets/${file}`)];
}

interface NodeLikeResponse {
  writeHead(status: number, headers: Record<string, string>): unknown;
  end(body?: string | Buffer): unknown;
}

/**
 * Serve a página do Studio e os dois arquivos dela. Fica num middleware, não
 * num controller, para os guards globais da aplicação não barrarem a página:
 * ela não traz dados, e cada pedido que ela faz passa pelo `context` e pelas
 * permissões de sempre. Usa só `writeHead`/`end` (Express e Fastify).
 */
export function studioMiddleware({ modulePath, studioPath, appName, appUrl }: { modulePath: string; studioPath: string; appName: string; appUrl?: string | undefined }) {
  const base = `/${trim(studioPath)}`;
  // O prefixo global (se houver) vem antes; o caminho do Studio termina ali ou segue com "/".
  const match = new RegExp(`^(.*?)${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=/|$)(.*)$`);
  let cache: Partial<Record<string, Buffer>> = {};
  return async (req: { method?: string; url?: string; originalUrl?: string }, res: NodeLikeResponse, next: () => void) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let pathname: string;
    try {
      pathname = decodeURIComponent((req.originalUrl ?? req.url ?? '/').split('?')[0]!);
    } catch {
      return next();
    }
    const found = match.exec(pathname);
    if (!found) return next();
    const prefix = found[1]!;
    const rest = found[2]!.replace(/\/+$/, '');

    if (!studioBuilt()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('A página do Studio não foi construída: rode o build de @dolfinhos/nestjs.');
    }
    if (rest === '') {
      const html = studioHtml({ appName, appUrl, endpoint: `${prefix}/${trim(modulePath)}`, assets: `${prefix}${base}/assets/` });
      res.writeHead(200, { ...STUDIO_HEADERS, 'content-type': 'text/html; charset=utf-8' });
      return res.end(req.method === 'HEAD' ? undefined : html);
    }
    const file = rest.startsWith('/assets/') ? rest.slice('/assets/'.length) : '';
    const type = Object.hasOwn(STUDIO_FILES, file) ? STUDIO_FILES[file] : undefined;
    if (!type) return next();
    try {
      const body = (cache[file] ??= await readFile(join(STUDIO_ASSETS, file)));
      res.writeHead(200, { 'content-type': type, 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' });
      return res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      cache = {};
      return next();
    }
  };
}
