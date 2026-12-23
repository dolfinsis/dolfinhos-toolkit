// Só para o compilador: se os tipos do pacote virarem `any`, estas linhas deixam de dar erro e a compilação falha.
import type { LanguageModel } from 'dolfinhos';
import { defineDolfinhos } from 'dolfinhos/nestjs';

// @ts-expect-error um número não é um modelo
export const modelo: LanguageModel = 42;
// @ts-expect-error opção que não existe
export const config = () => defineDolfinhos({ appName: 'x', naoExiste: 1 });
