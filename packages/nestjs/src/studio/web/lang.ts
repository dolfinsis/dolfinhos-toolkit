import { browserLocale, translator } from '@dolfinhos/studio';

/** A página segue o idioma do navegador: português ou inglês. */
export const locale = browserLocale();
export const tr = translator(locale);
document.documentElement.lang = tr('en', 'pt-BR');
