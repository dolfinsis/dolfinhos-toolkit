import { defineDolfinhos, type DefineDolfinhosOptions } from 'dolfinhos/nestjs';
import { anthropicProvider, deepseekProvider, openaiProvider, type LanguageModel } from 'dolfinhos';
import type { Usuario } from './login.js';

type Contexto = ReturnType<NonNullable<DefineDolfinhosOptions<any>['context']>>;

/** Tudo o que o CRM precisou escrever para ter IA. */
export const dolfinhosConfig = (model: LanguageModel) =>
  defineDolfinhos({
    appName: 'CRM de exemplo',
    model,

    // Quem está pedindo: o mesmo usuário que o guard do CRM reconheceu.
    context: (req): Contexto => {
      const u = req.usuario as Usuario | undefined;
      return u ? { actor: { type: 'user', id: u.id, tenantId: u.empresa, roles: [u.papel] }, tenantId: u.empresa, userId: u.id } : null;
    },
    adminRoles: ['ADMIN'],

    // A última regra que casar vence. O que não está aqui segue o padrão: consultar é livre, alterar pergunta.
    policies: [
      { match: { capability: 'lembrar' }, mode: 'auto', description: 'Guardar uma preferência da própria pessoa.' },
      { match: { capability: ['negocios_criar', 'negocios_mover'] }, mode: 'auto', description: 'O dia a dia do funil é livre.' },
      { match: { capability: 'negocios_criar' }, whenInput: ({ input }) => valorDe(input) > 10_000, mode: 'ask', description: 'Negócio acima de R$ 10 mil pergunta.' },
      // `final`: nenhuma empresa afrouxa no Studio.
      { match: { kind: 'delete', role: 'VENDEDOR' }, mode: 'deny', final: true, reason: 'Só quem administra exclui.' },
    ],

    // Os títulos e descrições deste exemplo estão nos decoradores.
    capabilitiesFile: false,
  });

/** O corpo da rota chega em `dados`. Sem um número válido, trata como alto: na dúvida, pergunta. */
const valorDe = (input: unknown) => {
  const valor = (input as { dados?: { valor?: unknown } }).dados?.valor;
  return typeof valor === 'number' ? valor : Infinity;
};

/** O primeiro provedor com chave no ambiente. */
export function modeloDoAmbiente(env = process.env): LanguageModel {
  const opcoes = [
    [env.ANTHROPIC_API_KEY, anthropicProvider, 'claude-sonnet-5-5'],
    [env.DEEPSEEK_API_KEY, deepseekProvider, 'deepseek-chat'],
    [env.OPENAI_API_KEY, openaiProvider, 'gpt-4.1-mini'],
  ] as const;
  for (const [chave, provedor, modelo] of opcoes) if (chave) return provedor().model(chave, env.DOLFINHOS_MODEL || modelo);
  throw new Error('Copie .env.example para .env e preencha a chave de um provedor (ANTHROPIC_API_KEY, DEEPSEEK_API_KEY ou OPENAI_API_KEY).');
}
