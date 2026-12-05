export const NEST_CONFIG_TEMPLATE = `import { boardTools, createOrchestrator, knowledgeTool, memoryPrompt, processMemoryPrompt, processMemoryTools, rememberTool, type FactSubjects, type MemoryScopes } from '@dolfinhos/core';
import {
  createPostgresAdapter,
  createPostgresEventBus,
  createPostgresAuditStore,
  createPostgresCatalogStore,
  createPostgresFactStore,
  createPostgresJobQueue,
  createPostgresKnowledgeStore,
  createPostgresMemoryItemStore,
  createPostgresSettingsStore,
  createPostgresTaskStore,
  createPostgresUsageStore,
} from '@dolfinhos/db-postgres';
import type { DolfinhosModuleOptions } from '@dolfinhos/nestjs';
import { openai } from '@ai-sdk/openai'; // troque pelo provedor que você usa
import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
const knowledge = createPostgresKnowledgeStore({ client: pool });
const facts = createPostgresFactStore({ client: pool });
// Procedimentos, restrições, preferências e histórico que a equipe aprova no Studio.
const memoryItems = createPostgresMemoryItemStore({ client: pool });
// Quadro de tarefas e missões: o que tem um operador como responsável roda sozinho no worker.
const board = createPostgresTaskStore({ client: pool });

// Sobre quem o assistente guarda memória: aqui, a própria pessoa (preferências de trabalho).
const subjects: FactSubjects<any> = ({ ctx }) => (ctx.userId ? { eu: { type: 'user', id: String(ctx.userId) } } : {});
const scopes: MemoryScopes<any> = ({ ctx }) => (ctx.userId ? { voce: { type: 'user', id: String(ctx.userId) } } : {});

/**
 * Configuração do Dolfinhos. As capacidades vêm das rotas da aplicação;
 * aqui você decide quem é o usuário, quais agentes existem e o que a IA pode
 * fazer sozinha, o que pergunta e o que nunca faz.
 */
export const dolfinhosConfig: DolfinhosModuleOptions = {
  // Quem está pedindo: leia o usuário que o seu guard de autenticação colocou na requisição.
  context: (req) =>
    req.user
      ? {
          actor: { type: 'user', id: req.user.id, tenantId: req.user.tenantId, roles: [req.user.role] },
          tenantId: req.user.tenantId,
          userId: req.user.id,
        }
      : null,

  // Quem pode editar as regras da empresa e ver a auditoria.
  canManage: (ctx) => Boolean((ctx.actor as { roles?: string[] }).roles?.includes('ADMIN')),

  // Um orquestrador: consulta direto, propõe planos e cria especialistas para executar.
  pod: ({ capabilities }) =>
    createOrchestrator({
      name: 'Assistente',
      capabilities: [
        ...capabilities,
        knowledgeTool({ store: knowledge, audience: 'internal' }),
        rememberTool({ store: facts, subjects }),
        ...processMemoryTools({ store: memoryItems, scopes }),
        ...boardTools({ store: board }),
      ],
      orchestratorCapabilities: [{ kinds: ['read'] }, { names: ['lembrar'] }],
      model: openai('gpt-4.1-mini'),
      // Vale para o orquestrador e para cada operador acionado: restrições, preferências e procedimentos aprovados.
      instructions: async ({ ctx, screen }) =>
        'Você ajuda o usuário a usar a aplicação. Use as ferramentas para consultar e agir; não invente dados.' +
        (await processMemoryPrompt({ store: memoryItems, ctx, screen, scopes })),
      systemPrompt: ({ ctx, screen }) => memoryPrompt({ store: facts, ctx, screen, subjects }),
    }),

  // Regras da aplicação. Padrão do toolkit: consultar é livre, o resto pergunta.
  policies: [
    { match: { capability: 'lembrar' }, mode: 'auto', description: 'Guardar uma preferência não precisa de aprovação.' },
    // { match: { kind: 'delete', role: 'AGENT' }, mode: 'deny', final: true, reason: 'Só administradores excluem.' },
  ],

  memory: createPostgresAdapter({ client: pool, table: 'dolfinhos.sessions' }),
  settings: createPostgresSettingsStore({ client: pool }),
  audit: createPostgresAuditStore({ client: pool }),
  knowledge,
  facts,
  memoryItems,
  // Resumo do que cada pessoa fez com a IA, consultado quando o assunto volta.
  episodes: true,
  // Fila no próprio Postgres: bots, automações e a agenda das empresas rodam fora do pedido HTTP.
  queue: createPostgresJobQueue({ client: pool }),
  // Avisos para as telas abertas (aprovações, quadro), entre todas as instâncias.
  bus: createPostgresEventBus({ client: pool }),
  board,
  usage: createPostgresUsageStore({ client: pool }),
  // O que entrou, saiu ou mudou de risco nas ações desde a última subida (log e aba Operadores do Studio).
  catalog: createPostgresCatalogStore({ client: pool }),
  // Preço por milhão de tokens, para a tela de custos e o limite mensal de cada empresa. Confira no seu provedor.
  pricing: { currency: 'USD', models: { 'gpt-4.1-mini': { input: 0.4, output: 1.6 } } },

  // Modelo usado pelo \`dolfinhos generate\` para escrever as descrições das ações.
  describeModel: openai('gpt-4.1-mini'),
  describeContext: 'Descreva a sua aplicação em uma frase.',
};
`;
