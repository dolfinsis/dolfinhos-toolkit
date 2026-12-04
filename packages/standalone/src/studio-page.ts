import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Onde o build põe `studio.js` e `studio.css`: dist/web, ao lado do código do
 * servidor (rodando de src, nos testes, o dist/web do pacote).
 */
export const STUDIO_ASSETS = [new URL('./web/', import.meta.url), new URL('../dist/web/', import.meta.url)]
  .map((u) => fileURLToPath(u))
  .find((dir) => existsSync(`${dir}studio.js`)) ?? fileURLToPath(new URL('./web/', import.meta.url));
export const studioBuilt = () => existsSync(`${STUDIO_ASSETS}studio.js`);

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

export function studioHtml({ appName, appUrl }: { appName: string; appUrl?: string | undefined }) {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Administração da IA · ${escape(appName)}</title>
<link rel="stylesheet" href="/studio/assets/studio.css">
</head>
<body>
<div id="root" data-app-name="${escape(appName)}"${appUrl ? ` data-app-url="${escape(appUrl)}"` : ''}></div>
<noscript>Ative o JavaScript para usar a administração da IA.</noscript>
<script src="/studio/assets/studio.js" defer></script>
</body>
</html>
`;
}
