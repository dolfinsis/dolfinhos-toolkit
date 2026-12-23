import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Pasta deste arquivo, no build ESM e no CJS. */
const here = typeof __dirname === 'string' ? __dirname : dirname(fileURLToPath(import.meta.url));

/**
 * Onde o build põe `studio.js` e `studio.css`: dist/web, ao lado do código
 * (rodando de src, nos testes, o dist/web do pacote).
 */
export const STUDIO_ASSETS =
  [join(here, 'web'), join(here, '..', 'dist', 'web'), join(here, '..', '..', 'dist', 'web')].find((dir) => existsSync(join(dir, 'studio.js'))) ??
  join(here, 'web');
export const studioBuilt = () => existsSync(join(STUDIO_ASSETS, 'studio.js'));

/** Os únicos arquivos servidos em `<studio>/assets/`. */
export const STUDIO_FILES: Record<string, string> = {
  'studio.js': 'text/javascript; charset=utf-8',
  'studio.css': 'text/css; charset=utf-8',
};

/**
 * A página só fala com o próprio servidor e não pode ser embutida em outro
 * site. `style-src 'unsafe-inline'` é para os atributos `style` do React.
 */
export const STUDIO_HEADERS: Record<string, string> = {
  'content-security-policy': [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; '),
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
};

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export interface StudioPageOptions {
  appName: string;
  /** Link "Voltar para a aplicação". */
  appUrl?: string | undefined;
  /** Rotas do Dolfinhos, como o navegador as vê. Padrão: `/dolfinhos`. */
  endpoint?: string;
  /** Onde ficam `studio.js` e `studio.css`. Padrão: `/studio/assets/`. */
  assets?: string;
}

export function studioHtml({ appName, appUrl, endpoint = '/dolfinhos', assets = '/studio/assets/' }: StudioPageOptions) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>AI assistant · ${escape(appName)}</title>
<link rel="stylesheet" href="${escape(assets)}studio.css">
</head>
<body>
<div id="root" data-app-name="${escape(appName)}" data-endpoint="${escape(endpoint)}"${appUrl ? ` data-app-url="${escape(appUrl)}"` : ''}></div>
<noscript>Turn on JavaScript to use the AI assistant. Ative o JavaScript para usar o assistente de IA.</noscript>
<script src="${escape(assets)}studio.js" defer></script>
</body>
</html>
`;
}
