# Dolfinhos Toolkit

Uma camada de IA para aplicações que já existem: CRM, service desk, ERP, financeiro. Você instala, aponta para a aplicação e ela passa a ter agentes que enxergam a tela, consultam e alteram dados pelas mesmas rotas que o usuário usa, e só fazem sozinhos o que as regras permitem.

A ideia é a mesma do Prisma: um arquivo de configuração, um comando que lê a aplicação e um serviço que você usa de qualquer lugar do backend.

| Pacote | O que faz |
| --- | --- |
| `@dolfinhos/core` | Agentes, handoffs, loop de execução, capacidades, motor de políticas, aprovação humana, auditoria |
| `@dolfinhos/server` | `createDolfinhos()` e `createMcpServer()`: cliente do painel (SSE), bots, automações e servidor MCP (Streamable HTTP) |
| `@dolfinhos/nestjs` | Descobre as rotas da aplicação NestJS e as transforma em capacidades; `defineDolfinhos`, `DolfinhosService`, Studio em `/dolfinhos/studio` e endpoint `/dolfinhos/mcp` |
| `@dolfinhos/react` | `DolfinhosProvider` e `useDolfinhos()`, sem componentes visuais |
| `@dolfinhos/studio` | Telas de administração prontas: aprovações, operadores, regras, automações, conhecimento, memória, custos, auditoria |
| `@dolfinhos/connectors` | Conectores: internet com proteção SSRF, APIs com OpenAPI, descoberta de rotas de Express, Fastify e Next.js, servidores MCP externos, WhatsApp (API oficial e Evolution API) e e-mail (SMTP e IMAP) e OAuth2 por empresa |
| `@dolfinhos/avatar` | Rosto dos operadores em SVG: forma arredondada em contorno, só com olhos, com expressões que seguem o que o agente está fazendo |
| `@dolfinhos/providers` | DeepSeek, Claude e ChatGPT prontos: modelo com a chave da empresa, teste de chave e lista de modelos |
| `@dolfinhos/db-postgres` | Sessões, regras, auditoria, uso, base de conhecimento, memória, memória de processos (`pgvector` opcional) e fila de trabalhos em Postgres |
| `dolfinhos` | Atalho para a CLI: `npx dolfinhos init` |
| `@dolfinhos/cli` | `dolfinhos init` (instala e configura em um comando), `dolfinhos doctor`, `dolfinhos generate` e `dolfinhos eval` |
| `@dolfinhos/standalone` | O Dolfinhos como servidor separado (imagem Docker), para Java, .NET, Go ou Python: as ações vêm do OpenAPI da aplicação |

Publicado no npm em `@dolfinhos/*`, mais o atalho `dolfinhos` para a CLI.

## Começo rápido (NestJS)

Na pasta da aplicação:

```bash
npx dolfinhos@latest init
```

O comando detecta o projeto e o gerenciador de pacotes, pergunta o provedor (DeepSeek, Claude ou ChatGPT) e a chave, instala os pacotes, cria `src/dolfinhos.config.ts`, registra o `DolfinhosModule` no `AppModule`, grava a chave no `.env` e confere se o `.env` está no `.gitignore`. Use `--yes` para aceitar os padrões sem perguntas. Suba a aplicação e abra o Studio:

```
http://localhost:3000/dolfinhos/studio
```

Lá dá para conversar com o assistente, aprovar ações e administrar regras, operadores e auditoria. Quem tem um dos papéis de `adminRoles` (padrão `ADMIN`) vê a administração; os demais, só a conversa. Se o login da aplicação é por token, passe-o no endereço: `.../dolfinhos/studio#token=<token>`. Para conferir tudo de uma vez (Studio, login, ações descobertas e resposta do modelo), com a aplicação no ar:

```bash
npx dolfinhos doctor --url http://localhost:3000/dolfinhos --token <token de um admin>
```

Cada problema vem com o que mudar. Com `app.setGlobalPrefix('api')`, os endereços ficam em `/api/dolfinhos`.

A configuração gerada usa `defineDolfinhos`, que monta o essencial a partir de duas coisas: quem é o usuário (`context`, lendo o `req.user` que o seu guard preenche) e qual modelo usar:

```ts
export const dolfinhosConfig = defineDolfinhos({
  appName: 'crm',
  context: (req) => (req.user ? { actor: { type: 'user', id: String(req.user.id), roles: req.user.roles }, userId: req.user.id } : null),
  adminRoles: ['ADMIN'],
  model: deepseekProvider().model(process.env.DEEPSEEK_API_KEY ?? '', 'deepseek-chat'),
});
```

Ele monta o assistente (orquestrador com operadores, base de conhecimento, memória e quadro de tarefas), as regras padrão e o Studio. Qualquer opção do `DolfinhosModule.forRoot` pode ser passada por cima. Sem `stores`, tudo fica em memória e some ao reiniciar (o módulo avisa no log). Para guardar em Postgres:

```ts
import { postgresStores } from '@dolfinhos/db-postgres';
import { Pool } from 'pg';

stores: postgresStores(new Pool({ connectionString: process.env.DATABASE_URL })),
```

Se o projeto já tem `DATABASE_URL`, o `init` pergunta se deve usar o Postgres e já escreve isso.

Ao subir, o módulo lê os controllers e transforma cada rota autenticada numa capacidade, usando os schemas Zod que a aplicação já declara em `@Body`, `@Param` e `@Query`. Rotas públicas, SSE e upload ficam de fora. Para nomes e descrições legíveis, com a aplicação rodando:

```bash
npx dolfinhos generate --url http://localhost:3000/dolfinhos --token <token de um admin>
```

O resultado vai para `dolfinhos.capabilities.json`, para o time revisar e versionar. Rodar de novo só descreve o que é novo; o que foi ajustado à mão fica.

## Começo rápido (Java, .NET, Go, Python)

Para backends que não são Node, o Dolfinhos roda como servidor separado (`@dolfinhos/standalone`, imagem Docker), ao lado da aplicação e de um Postgres. As ações vêm do OpenAPI da aplicação (no Spring, o springdoc publica em `/v3/api-docs`) e cada uma chama a API com o token da própria pessoa, então as permissões continuam na aplicação. Quem está pedindo é lido do JWT (segredo ou JWKS do Keycloak, Auth0, Cognito) ou de um endpoint `/me` da aplicação.

```bash
cp packages/standalone/docker-compose.example.yml packages/standalone/docker-compose.yml
cp packages/standalone/.env.example packages/standalone/.env   # APP_OPENAPI_URL, AUTH_*, modelo
cd packages/standalone && docker compose up -d
```

A administração da IA vem pronta em `/studio`: basta um link no menu da aplicação. Variáveis, Spring Security e front-end em [packages/standalone/README.md](packages/standalone/README.md).

## Começo rápido (Express, Fastify, Next.js)

O `npx dolfinhos init` ainda é só para NestJS; nesses projetos ele explica este caminho e sai sem mudar nada. Sem NestJS, a aplicação descreve as próprias rotas em OpenAPI e o servidor separado faz o resto (o mesmo da seção acima, com `APP_OPENAPI_URL` apontando para a rota abaixo). Cada ação chama a aplicação com o login da própria pessoa. Login, cadastro, webhooks, health e o próprio Dolfinhos ficam de fora (`DEFAULT_EXCLUDE`); caminhos com curinga também, com aviso.

```ts
import { expressRoutes, fastifyRoutes, isServiceRequest, openApiFromRoutes } from '@dolfinhos/connectors';

const ajustes = { 'POST /api/cards/:id/move': { summary: 'Mover negócio', risk: 'high' }, 'DELETE /api/contas/:id': { ignore: true } };

// Express (4 ou 5), depois de registrar as rotas:
app.get('/dolfinhos/openapi.json', (req, res) => {
  if (!isServiceRequest(req.headers.authorization, process.env.APP_SERVICE_TOKEN)) return res.sendStatus(401);
  res.json(openApiFromRoutes(expressRoutes(app), { title: 'CRM', serverUrl: 'https://crm.suaempresa.com.br', routes: ajustes }));
});

// Fastify, antes de registrar as rotas (aproveita schema.body, schema.querystring e schema.params):
const rotas = fastifyRoutes(fastify);
```

No Next.js (App Router), a descoberta lê os arquivos na hora do build: `npx dolfinhos openapi --next app --name CRM --server https://crm.suaempresa.com.br` escreve `dolfinhos-openapi.json` (ajustes por rota em `dolfinhos.routes.json`), que uma rota protegida por `isServiceRequest` entrega. O tipo de cada ação vem do verbo; `x-dolfinhos` na especificação (`kind`, `risk`, `ignore`) ajusta, e vale também para OpenAPI escrito à mão.

## Os conceitos

### Capacidades

Cada coisa que a aplicação sabe fazer: `pipes_create_pipe`, `contacts_list`... Cada uma tem:

- **tipo:** `read`, `create`, `update`, `delete`, `action` ou `send` (fala com alguém de fora);
- **risco:** `low`, `medium` ou `high`;
- **etiquetas e entidade.**

Na descoberta automática, a capacidade chama a própria API da aplicação com o token do usuário. Valem as mesmas permissões, validações e mensagens de erro da tela.

- **Bloqueios de caminho:** parâmetros `.` e `..` são recusados, e o caminho montado é conferido contra o da rota, para a chamada nunca cair em outra rota.
- **Precedência:** o arquivo gerado tem a menor; o decorador no código vem acima dele; as `overrides` da configuração vencem os dois.
- **Tipo coerente com o verbo:** uma rota que não é GET nunca vira leitura, e DELETE é sempre exclusão.
- **Arquivo de capacidades:** se estiver inválido, ou se o caminho indicado não existir, a aplicação não sobe. Perder os `ignore` exporia ações que o time escondeu.
- **Exposição:** por padrão, toda rota autenticada vira capacidade. Use `include` para trabalhar com uma lista permitida e `uriVersioning` se a API for versionada por URI.
- **`dolfinhos generate`:** só funciona fora de produção, por padrão (`canDescribe`).
- **Mudanças entre subidas:** com `catalog: createPostgresCatalogStore({ client: pool })`, cada subida compara as capacidades com a anterior. O que entrou, saiu ou mudou de tipo, risco ou parâmetros vai para o log e para um aviso na aba Operadores do Studio (`GET /dolfinhos/capabilities/changes`), e os operadores que ficaram sem ações, ou cujas ações citadas pelo nome sumiram, aparecem marcados.
- **No CI:** `dolfinhos generate --check` sai com código 1 se o arquivo de capacidades ficou desatualizado (ação sem descrição ou entrada de ação que não existe mais), sem chamar a IA.

Para ajustar uma rota, use o decorador ou o arquivo gerado:

```ts
@AiCapability({ title: 'Mover negócio', risk: 'high' })
@Post('cards/:id/move')
moveCard() {}

@AiIgnore() // a IA nunca vê
@Post('auth/login')
login() {}
```

Capacidades que não são rotas também existem, com `defineTool` (`kind`, `risk`, `tags`, `parameters` em Zod e `execute`).

### Políticas: o que a IA faz sozinha, o que pergunta, o que nunca faz

Cada capacidade recebe um modo: `auto`, `ask` (pausa e pede aprovação na tela) ou `deny` (nem aparece para o modelo). As regras da aplicação vêm em camadas, e a última que casar vence:

1. **Padrões do toolkit:**
   - consultar é livre;
   - criar, editar e executar perguntam, e a empresa pode liberar;
   - excluir, enviar mensagem e o que é de alto risco perguntam, e só a aplicação libera.
2. **Regras da própria tool:** `requiresApproval: true` é um piso que nenhuma camada afrouxa; `canExecute` nega de forma final.
3. **Regras da aplicação,** no config. Uma regra com `final` encerra a decisão.

Por cima vêm as **regras de cada empresa,** gravadas no banco. Elas só restringem, nunca afrouxam, a não ser onde a regra da aplicação que decidiu é `tenantOverridable`. Uma empresa pode, por exemplo, liberar a criação de fases, mas nunca transformar uma exclusão em automática por conta própria. Se o banco de regras não responder, a execução para em vez de seguir sem elas.

```ts
policies: [
  // Agente não mexe em configuração. `final`: nenhuma empresa afrouxa.
  { match: { capability: ['pipes_create_pipe', 'products_*'], role: 'AGENT' }, mode: 'deny', final: true, reason: 'Só administradores.' },
  // Bots e automações nunca excluem.
  { match: { actorType: 'service', kind: 'delete' }, mode: 'deny', final: true },
  // Mover negócio é livre, menos acima de R$ 10 mil.
  { match: { capability: 'pipes_move_card' }, mode: 'auto' },
  { match: { capability: 'pipes_move_card' }, mode: 'ask', whenInput: ({ input }) => valorDe(input) > 1_000_000 },
]
```

O `match` combina capacidade (aceita `*` no fim), tipo, risco, etiqueta, entidade, canal, tipo de ator e papel. `when` testa o contexto; `whenInput` testa os dados da chamada e só vale na hora de executar.

Cada empresa ajusta as suas regras e preferências por `GET/PUT /dolfinhos/settings`. Só quem passa no `canManage` acessa essa rota:

```json
{
  "rules": [{ "match": { "capability": "pipes_update_phase" }, "mode": "auto", "description": "Fases sem aprovação" }],
  "instructions": "Respostas curtas. Nunca prometa prazo de entrega."
}
```

As `instructions` entram no prompt de todos os agentes daquela empresa.

### Atores e canais

O contexto de cada pedido diz **quem** pede e **onde**:

```ts
{ actor: { type: 'user', id, tenantId, roles: ['ADMIN'] }, channel: 'app' }
{ actor: { type: 'service', id: 'bot-vendas', tenantId }, channel: 'bot' }
```

As políticas leem isso, a sessão pertence a esse dono e a auditoria registra os dois.

### Usar de qualquer lugar do backend

```ts
constructor(private readonly ai: DolfinhosService) {}

const result = await this.ai.client.task({ ctx, instruction: 'Resuma os negócios parados há 7 dias' });
// result: { status, text, pendingApproval, sessionId, events }

await this.ai.client.chat({ ctx, sessionId, message: 'e o contato?' });
await this.ai.client.approve({ ctx, sessionId, executionId, approved: true });
```

Fora do NestJS, `createDolfinhos({ pod, memory, policies, settings, audit })` dá o mesmo cliente, e `toFetchHandler`/`toNodeHandler` expõem o painel em Next.js, Hono, Express ou Fastify.

### Auditoria

Toda decisão sobre uma ação que muda dados fica registrada: o que foi pedido, quem pediu, em que canal, se foi automática, aprovada, recusada ou negada, e qual regra decidiu. Consultas entram só com `auditReads: true`. A rota é `GET /dolfinhos/audit`.

### Orquestrador: agentes sob demanda

O jeito recomendado de montar o assistente é um orquestrador. Ele conversa e consulta direto. Para mudar alguma coisa, ele:

1. **Procura as ações certas** com `buscar_capacidades`, entre todas as que a política deixa aquele usuário usar.
2. **Propõe um plano** com `propor_plano`, quando o pedido tem duas ou mais alterações. O usuário aprova o plano inteiro de uma vez.
3. **Cria um especialista** com `delegar_tarefa`: um agente novo, só com as ações da tarefa e as consultas da mesma área, que faz o trabalho e devolve um resumo com `concluir_tarefa`.

```ts
pod: ({ capabilities }) =>
  createOrchestrator({
    name: 'Assistente',
    capabilities,
    model: modeloRapido, // orquestrador
    workerModel: modeloForte, // especialistas
    planCovers: ['create', 'update', 'action'], // padrão
    instructions: ({ ctx }) => `Você atende ${ctx.actor.name}.`,
  }),
```

Regras do plano aprovado:

- **O que ele libera:** só as ações que listou, no número de vezes listado ("renomear 3 fases" libera 3 edições), e só até o fim daquele pedido. Uma nova mensagem encerra o plano.
- **O que ele não libera:**
  - exclusões e mensagens para clientes, que continuam pedindo aprovação uma a uma, a não ser que a aplicação inclua esses tipos em `planCovers`;
  - ações de risco alto, a não ser com `planCoversHighRisk`;
  - pisos (`requiresApproval`);
  - regras que pedem aprovação conforme os dados da chamada, como um valor acima do limite;
  - negações da política.
- **O que o card diz:** o plano libera cada ação em qualquer registro, até o número de vezes listado.
- **Auditoria:** cada ação executada sob um plano é registrada com o id dele (`plano:<id>`).
- **Sessão:** os especialistas criados ficam gravados nela. Uma aprovação no meio do trabalho de um especialista retoma com ele; uma mensagem nova volta para o orquestrador.
- **Limites:** um especialista por vez, e no máximo `maxWorkers` (padrão 5) por pedido.

### Operadores: a equipe de IA de cada empresa

Um especialista do orquestrador existe só durante um pedido. Um **operador** fica cadastrado: tem nome, rosto, função, jeito de trabalhar e o que nunca fazer. Cada empresa começa com um, o **operador-chefe** (o próprio orquestrador). Depois:

- **O chefe aciona** os operadores da equipe com `acionar_operador`, e só cria especialista temporário quando ninguém cobre o trabalho.
- **O chefe propõe** um operador novo com `propor_operador` quando um tipo de trabalho se repete. A proposta fica inativa até alguém que administra revisar e ativar no Studio.
- **Quem administra cria, edita, pausa e arquiva** na aba Operadores do Studio.

```ts
const operators = createPostgresOperatorStore({ client: pool }); // ou createInMemoryOperatorStore()

DolfinhosModule.forRoot({
  // ...
  operators,
  pod: ({ capabilities }) => createOrchestrator({ name: 'Assistente', capabilities, model, operators: { store: operators } }),
});
```

- **As ações do operador vêm por área.** Etiquetas e entidades das capacidades (`{ tags: ['chamados'], kinds: ['read', 'update'] }`), não nomes: uma rota nova com a mesma etiqueta entra sozinha.
- **Nunca mais do que quem pediu.** Ao ser acionado, o operador recebe só as ações da área dele que a política deixa aquele contexto usar, e cada ação ainda passa pela política e pelas aprovações. Um operador nunca cria outro ativo.
- **O chefe não sai de cena:** fica sempre ativo, e o id `chefe` é reservado.
- **Limites por operador** (Studio, no cadastro): ações por vez (alterações, não consultas, cada vez que é acionado), chamadas à IA por minuto e custo nas últimas 24 horas. Os dois últimos são conferidos ao acionar e precisam do uso: `operators: { store: operators, usage }`, o mesmo `usage` do módulo. O uso entra no registro ao fim de cada execução, então é um freio, não um teto exato. O limite mensal da empresa continua valendo por cima.
- **Rotas:** `GET /dolfinhos/operators` (quem administra vê todos; os outros, só os ativos, para mostrar nome e rosto) e `POST /dolfinhos/operators` (cria sem `version`, edita com a `version` lida; `409` se outra pessoa gravou antes).
- **No painel:** o evento `agent.active` traz `operatorId`. Use `<OperatorHead>` de `@dolfinhos/avatar/react` com `expressionFor(evento.type)` para o rosto reagir: pensando, falando, usando ferramenta, esperando aprovação, feliz ao terminar, erro.

### Agentes fixos

Se preferir um time fixo, os agentes são montados a partir do catálogo por seletor, sem listar tools uma a uma:

```ts
pod: ({ capabilities }) =>
  createPod({
    name: 'Assistente',
    entryAgentId: 'assistente',
    capabilities,
    agents: [
      { id: 'assistente', name: 'Assistente', model, systemPrompt: '...', capabilities: { kinds: ['read'] }, handoffs: ['funil'] },
      { id: 'funil', name: 'Funil', model, systemPrompt: '...', capabilities: [{ kinds: ['read'] }, { tags: ['pipes', 'cards'] }] },
    ],
  }),
```

### Bots de cliente

Um bot de atendimento é outro pod, com tools que só enxergam a conversa aberta, e roda como um ator de serviço (um usuário técnico da aplicação, com permissões próprias):

```ts
DolfinhosModule.forRoot({
  // ...
  pods: (args) => ({ bot: createBotPod(args) }),
  // Contexto do ator de serviço, com as credenciais com que ele chama a API.
  serviceContext: ({ tenantId, channel, meta, moduleRef }) => assistente.context(tenantId, channel, meta),
  // Depois que alguém aprova um pedido do bot, a resposta dele vai para o cliente.
  onRunFinished: ({ source, pod, meta, result }) => { if (source === 'inbox' && pod === 'bot') entregar(meta, result.text) },
})

// Na chegada de cada mensagem do cliente:
const result = await this.ai.client.chat({
  ctx,                                   // ator de serviço, canal 'bot'
  pod: 'bot',
  sessionKey: `bot:${conversa}:${mensagem}`, // criada se não existir
  history,                               // a conversa que a aplicação já guarda (só texto)
  message,
  meta: { conversationId, contato },     // aparece na caixa de aprovações
});
```

Modelo, temperatura e prompt do agente aceitam função do contexto (`model: ({ ctx }) => ...`), então cada produto pode ter os seus.

### Caixa de aprovações

O que um bot ou uma automação pede e a política manda perguntar fica esperando alguém da equipe, sem bloquear o cliente. `GET /dolfinhos/approvals` lista os pedidos da empresa (só sessões de atores de serviço) e `POST /dolfinhos/approvals/:sessionId` com `{ executionId, approved }` decide. A ação roda como o ator de serviço, e a auditoria guarda quem aprovou (`decidedBy`). Quem decide: `canApprove` (padrão: `canManage`).

### Eventos e automações

A aplicação declara os eventos que emite, e cada empresa escreve automações em linguagem natural sobre eles, nas configurações:

```ts
events: { 'card.phase_entered': { description: 'Um negócio entrou numa fase.' } },
triggers: [{ id: 'boas-vindas', event: 'card.created', instruction: (p) => `Dê boas-vindas ao negócio ${p.titulo}.` }],

// Em qualquer lugar do backend (não espera; erros vão para onError):
this.ai.emit('card.phase_entered', { tenantId, payload: { cardId, fase } });
```

```json
{ "rules": [], "automations": [{ "id": "proposta-24h", "event": "card.phase_entered", "instruction": "Se a fase for Proposta, anote: enviar em até 24h." }] }
```

Cada gatilho e automação roda como ator de serviço, numa sessão própria, com as mesmas políticas: o que pede aprovação vai para a caixa. Os dados do evento chegam ao modelo marcados como informação, não como instrução. `GET /dolfinhos/events` lista os eventos para a tela de automações.

### Base de conhecimento

Documentos da empresa (perguntas frequentes, políticas, explicações) que os agentes consultam com uma tool. Cada documento é `internal` (só o assistente da equipe) ou `all` (também o bot de cliente). No Postgres a busca usa o full-text em português sobre o texto sem acento, sem extensão nem chave de embeddings.

```ts
knowledgeTool({ store: knowledge, audience: 'internal' }) // painel
knowledgeTool({ store: knowledge, audience: 'all' })      // bot de cliente: documentos internos nunca chegam a ele
```

### Memória de longo prazo

Fatos curtos sobre alguém, guardados por uma tool e lidos no prompt das próximas conversas, cercados como dados. A aplicação decide sobre quem cada conversa pode guardar:

```ts
const subjects: FactSubjects<Ctx> = ({ ctx }) => ({ eu: { type: 'user', id: ctx.userId } });
rememberTool({ store: facts, subjects });
systemPrompt: ({ ctx, screen }) => memoryPrompt({ store: facts, ctx, screen, subjects }),
```

Separe o que vem de cada lado. O que a equipe anota sobre um cliente fica num tipo próprio, que o bot de atendimento nunca lê; o que o bot guardou do que o cliente disse chega ao painel por `unverified`, num bloco à parte marcado como relato não verificado, sem opção de gravar ali:

```ts
memoryPrompt({ store: facts, ctx, screen, subjects, unverified: relatosDoCliente })
```

No painel, peça aprovação para gravar (o padrão: `lembrar` é `create`); o prompt pode ter relatos de clientes, e cada gravação passa por uma pessoa. Se a opção de memória depende da tela (o contato aberto), ponha o id no nome dela (`contato:<id>`): uma aprovação dada depois de trocar de tela falha em vez de gravar no lugar errado.

Num bot, só lembre do cliente quando o canal prova quem ele é (WhatsApp, e-mail): no chat de um site qualquer um digita o e-mail de outra pessoa. Cada pessoa vê e apaga os próprios fatos (`GET/DELETE /dolfinhos/facts`); quem administra vê todos. São guardados os 50 mais recentes por pessoa.

### Memória de processos

O que a equipe quer que os operadores sigam, além dos fatos sobre pessoas. São quatro tipos, cada um valendo para a empresa toda, um operador, uma pessoa ou um cliente:

| Tipo | Exemplo | Quem grava | Como vira comportamento |
|---|---|---|---|
| Procedimento | "Reembolso: conferir NF → abrir chamado → avisar o financeiro" | O operador propõe depois de uma tarefa de vários passos; uma pessoa aprova | `consultar_memoria` antes de planejar; vira plano sugerido |
| Restrição | "Nunca enviar boleto por WhatsApp" | Uma pessoa, ou o operador propõe depois de uma recusa | Instruções de todos os operadores e, com bloqueio, regra `deny` garantida |
| Preferência | "Bia quer resumo em tópicos" | Uma pessoa, ou ela mesma pelo assistente (vale na hora) | Instruções |
| Episódio | "Pedido: marque o 9 como entregue. Feito: Atualizar pedido" | Sozinho, ao fim de cada execução que alterou algo | `consultar_memoria` quando o assunto volta |

```ts
const memoryItems = createPostgresMemoryItemStore({ client: pool });
const scopes: MemoryScopes<Ctx> = ({ ctx }) => ({ voce: { type: 'user', id: ctx.userId } });

createOrchestrator({
  capabilities: [...capabilities, ...processMemoryTools({ store: memoryItems, scopes })],
  // Nas instruções comuns, chega também a cada operador acionado.
  instructions: async ({ ctx, screen }) => 'Você ajuda...' + (await processMemoryPrompt({ store: memoryItems, ctx, screen, scopes })),
  operators: { store: operators, memory: memoryItems }, // a memória de cada operador vai só para ele
});

DolfinhosModule.forRoot({ memoryItems, episodes: true /* ou ({ meta }) => ({ scope: { type: 'contact', id: ... } }) */ });
```

O que um operador propõe fica esperando revisão na aba Memória do Studio (até 30 por empresa), onde quem administra aprova, edita, recusa, define validade e escolhe a ação que uma restrição bloqueia. Uma memória quase igual a outra do mesmo tipo e escopo atualiza a existente em vez de duplicar, e uma proposta nunca rebaixa algo já aprovado. Episódios são resumos montados do pedido, das ações feitas e da resposta, sem chamar o modelo de novo; ficam os 100 mais recentes por escopo. O bot de cliente só vê o que estiver marcado para ele (`audience: 'all'`).

A busca no Postgres usa o full-text em português. Para buscar também por significado, passe `embeddings: { dimensions, embed }`: a tabela ganha a coluna do `pgvector` e a busca soma as duas notas. Sem isso, nenhuma extensão é necessária.

### Agenda e fila

Com uma fila, o trabalho pesado sai do pedido HTTP. `emit` e `enqueueChat` só enfileiram; um worker roda os trabalhos com repetição (30 s, 1 min, 2 min... até 1 h) e uma chave de idempotência descarta o mesmo webhook entregue duas vezes. A entrega é pelo menos uma vez. A fila do Postgres usa `for update skip locked`, então várias instâncias dividem o trabalho sem Redis.

```ts
DolfinhosModule.forRoot({
  queue: createPostgresJobQueue({ client: pool }),
  // worker: false nas instâncias que só atendem HTTP, se houver um processo só para a fila.
});

// No webhook do WhatsApp: responde 200 na hora; a resposta ao cliente sai no onRunFinished.
for (const m of adapter.parse(JSON.parse(rawBody))) {
  await dolfinhos.enqueueChat({ tenantId, actor: botActor, channel: 'bot', pod: 'bot', message: m.text, sessionKey: `whatsapp:${m.from}`, meta: { telefone: m.from }, key: `whatsapp:${m.id}` });
}
```

Cada empresa monta a própria agenda no Studio (aba Automações): "dias úteis às 8h, liste os chamados parados há 48h", com o operador que faz o trabalho. É um cron de 5 campos no fuso da empresa (padrão `America/Sao_Paulo`, com horário de verão onde houver), no máximo a cada 5 minutos. A tarefa roda como ator de serviço `schedule:<id>`, com as regras de sempre; o que pede aprovação vai para a caixa. O próximo horário entra na fila antes de rodar, horários perdidos com o sistema parado são pulados e uma tarefa agendada que falhou não é repetida, para não fazer duas vezes. Fora do Nest, rode `dolfinhos.startWorker()` ou chame `dolfinhos.runJobs()` de um cron.

Marque uma tarefa da agenda como relatório (“Guardar o resultado como relatório”, ou `report: true`) e cada rodada fica guardada: o texto final e as tabelas e gráficos das consultas de análise. A aba Relatórios do Studio mostra os 30 últimos de cada tarefa (`GET /dolfinhos/reports`, quem administra). Para mandar por e-mail ou WhatsApp, use o gancho:

```ts
DolfinhosModule.forRoot({
  reports: createPostgresReportStore({ client: pool }),
  onReport: async (report, { moduleRef }) => moduleRef.get(MailService, { strict: false }).enviarRelatorio(report),
});
```

Trabalhos da própria aplicação usam a mesma fila: `jobs: { sincronizar_erp: async (job) => ... }` e `queue.enqueue({ type: 'sincronizar_erp', ... })`.

### Avaliações (`dolfinhos eval`)

Uma conversa real vira teste de regressão. `eval record` grava o que a IA respondeu, o resultado de cada ação e o que aconteceu com cada uma (rodou, pediu aprovação, foi barrada). `eval run` repete os casos na aplicação de agora com as respostas gravadas: a IA não é chamada e nenhuma ação roda de verdade (só as da orquestração, como acionar um operador). O que muda é a aplicação: uma regra que passou a barrar, um parâmetro renomeado, uma ação que sumiu ou um operador sem permissão aparecem como diferença.

```bash
npx dolfinhos eval record --url http://localhost:3000/dolfinhos --token <admin> --session <id> --name "cancelar pedido pago"
npx dolfinhos eval run --url http://localhost:3000/dolfinhos --token <admin>   # lê evals/*.json; sai com 1 se algo mudou
```

As rotas são `POST /dolfinhos/evals/record` e `POST /dolfinhos/evals/run` (quem administra; a repetição usa as regras da empresa de quem chama). No servidor: `dolfinhos.evals.record({ sessionId, name, ctx })` e `dolfinhos.evals.run({ evalCase, ctx })`; no core, `recordEval` e `runEval` funcionam sem servidor, direto num teste. As saídas das ações ficam no arquivo (chaves são tiradas e textos longos cortados): revise antes de versionar, pode haver dados de clientes. Casos grandes podem passar do limite de corpo do Nest (100 KB por padrão); aumente com `app.useBodyParser('json', { limit: '2mb' })`.

### Quadro de tarefas e missões

Um quadro compartilhado entre operadores e pessoas. Uma missão é uma tarefa com prazo e subtarefas. Tarefa aberta com um operador como responsável é trabalho pendente: o worker a pega e roda como ator de serviço `board:<id>`, sempre na mesma conversa, com o ponto de retomada e os últimos relatos. O operador conclui, devolve para uma pessoa (`esperando_pessoa`) ou marca para olhar de novo em algumas horas. Se a rodada terminar sem atualizar a tarefa, parar numa aprovação ou falhar, ela volta para uma pessoa com o motivo; depois de 20 rodadas sem fechar, também.

```ts
const board = createPostgresTaskStore({ client: pool });
DolfinhosModule.forRoot({
  board,
  pod: ({ capabilities }) => createOrchestrator({ capabilities: [...capabilities, ...boardTools({ store: board })], ... }),
});
```

As ferramentas são `quadro_ver`, `quadro_criar` e `quadro_atualizar` (só organizam o trabalho; cada ação feita depois passa pela política uma a uma). Passar uma tarefa para um operador faz ele trabalhar sozinho, então pela conversa só atores de serviço podem (`canAssignOperators` muda isso); pessoas passam no Studio. Não dê estas ferramentas a um bot de cliente.

No Studio (aba Tarefas), o que espera uma pessoa aparece primeiro. Quem administra faz tudo; os outros criam tarefas para pessoas e mexem nas que são deles. Mudar responsável ou situação usa a versão lida, para não sobrescrever o que o operador acabou de fazer. Rotas: `GET /dolfinhos/board` (`status=all`, `mine=1`, `parent=<id>`) e `POST /dolfinhos/board`.

### Consultas de análise

O operador responde "quanto vendemos por mês?" usando consultas que a aplicação declara, nunca SQL livre. A empresa vem do contexto do servidor, não do modelo: filtre sempre por `tenantId`.

```ts
const vendasPorMes = defineQuery({
  name: 'vendas_por_mes',
  title: 'Vendas por mês',
  description: 'Total vendido e meta de cada mês.',
  parameters: z.object({ meses: z.number().int().min(1).max(24).default(6) }),
  columns: [
    { key: 'mes', label: 'Mês' },
    { key: 'vendido', label: 'Vendido', type: 'money' },
    { key: 'meta', label: 'Meta', type: 'money' },
  ],
  run: ({ meses }, { tenantId, limit }) => repo.vendasPorMes(tenantId, meses, limit),
});

createOrchestrator({ capabilities: [...capabilities, ...analysisTools([vendasPorMes])], ... });
```

Cada consulta vira uma ferramenta de leitura (etiqueta `analise`, para dar só a operadores dessa área). O modelo pode pedir `mostrar: { como: 'barras', titulo: '...' }` (ou `tabela`, `linhas`, `pizza`): ele vê no máximo 50 linhas, e a tela recebe um artefato com até 500 linhas no `tool.result`. As linhas passam só com as colunas declaradas. Uma ferramenta própria também pode mostrar algo devolvendo `withArtifact(saida, artefato)`.

### Uso e custos

Cada execução registra tokens por modelo (inclusive os lidos do cache). Com uma tabela de preços, vira custo, e cada empresa pode ter um limite mensal: ao chegar nele, as execuções param antes de chamar o modelo, sem consumir aprovações pendentes.

```ts
usage: createPostgresUsageStore({ client: pool }),
pricing: { currency: 'USD', models: { 'deepseek-flash': { input: 0.14, cachedInput: 0.0028, output: 0.28 } } },
```

`GET /dolfinhos/usage?from&to` devolve o total, por dia, por canal e por modelo; o limite fica nas configurações da empresa (`budget: { monthly }`).

Dê um `fallback` na tabela (o preço do modelo mais caro que você usa): um modelo fora dela passa a contar no custo e no limite, e o primeiro uso de um modelo sem preço nenhum vai para `onError`. O limite é conferido antes de cada execução, então execuções que começam juntas passam todas: é um teto aproximado.

### Desempenho de cada operador

Na aba Operadores do Studio, o quadro Desempenho mostra, para os últimos 7 ou 30 dias, o que cada operador fez: ações, aprovação (aprovadas sobre as que pediram alguém), barradas por regra ou limite, erros, tarefas concluídas no quadro, tempo médio para concluir e custo. Os números vêm da auditoria (que agora grava o operador de cada ação), do uso por operador e do quadro. Rota: `GET /dolfinhos/operators/stats?from&to` (quem administra); no servidor, `dolfinhos.operators.stats({ tenantId, from, to })`. Consultas só contam com `auditReads`.

### OpenTelemetry

Passe o tracer da aplicação e cada execução vira um span `invoke_agent <pod>` (empresa, sessão, origem, canal, situação e tokens), com um span `execute_tool <ferramenta>` por chamada (operador, decisão da política e situação). O span da ferramenta fica ativo enquanto ela roda: o que a aplicação já mede (banco, HTTP) aparece dentro dele. Entradas e saídas não vão para o trace.

```ts
import { trace } from '@opentelemetry/api';
DolfinhosModule.forRoot({ tracer: trace.getTracer('dolfinhos'), ... });
```

O toolkit não depende do `@opentelemetry/api`: sem tracer, nada é medido.

### Chave de API por empresa

Cada empresa pode cadastrar a própria chave do provedor de IA e pagar o próprio uso. A chave é testada antes de salvar, fica criptografada (AES-256-GCM, presa à empresa e ao provedor) e nunca volta para o navegador: as telas veem só o final dela.

```ts
credentials: {
  store: createPostgresCredentialStore({ client: pool, encryptionKey: process.env.DOLFINHOS_ENCRYPTION_KEY }),
  providers: { deepseek: { label: 'DeepSeek', validate: testarChave } },
},

// O modelo usa a chave de quem pede:
model: async ({ ctx }) => createDeepSeek({ apiKey: await chaveDaEmpresa(ctx.tenantId) })('deepseek-flash'),
```

O segredo `encryptionKey` fica no ambiente, nunca no banco; trocá-lo invalida as chaves salvas. As rotas são `GET /dolfinhos/credentials`, `PUT /dolfinhos/credentials/:nome` e `DELETE /dolfinhos/credentials/:nome`, só para quem administra; no servidor, `client.credentials.get(tenantId, nome)` devolve a chave para uso.

### Provedores e modelos por empresa

Cada empresa escolhe o provedor (DeepSeek, Claude, ChatGPT…) e um modelo para cada papel da aplicação, da lista que a chave dela enxerga. O roteador decide, a cada pedido, qual modelo e qual chave usar: a escolha da empresa, a chave que ela cadastrou com os modelos sugeridos, ou a conta da plataforma.

```ts
const models = createModelRouter({
  providers: { deepseek: deepseekProvider(), anthropic: anthropicProvider({ defaults: { assistente: 'claude-opus-5-5' } }), openai: openaiProvider() },
  roles: { assistente: { label: 'Assistente' } },
  credentials, settings,
  platform: { provider: 'deepseek', apiKey: process.env.DEEPSEEK_API_KEY },
});

createOrchestrator({ ..., model: ({ ctx }) => models.model(ctx.tenantId, 'assistente') });
createDolfinhos({ ..., models, credentials: { store: credentials } });
```

As rotas são `GET /dolfinhos/models`, `GET /dolfinhos/models/:provedor/available`, `PUT /dolfinhos/models` e `DELETE /dolfinhos/models` (volta ao automático), só para quem administra. Os provedores das chaves passam a vir do roteador, com o teste de chave de cada um. Empresa sem chave e sem plataforma recebe `MissingModelError`, com a mensagem do que fazer.

### Conectores que cada empresa liga

Na aba Conectores do Studio, quem administra escolhe um conector, cola a credencial, testa e liga, sem mexer no código. Os dados vão para o mesmo cofre das chaves (criptografados), segredos nunca voltam para a tela (só o final) e as ações do conector só aparecem para os operadores da empresa enquanto ele estiver ligado.

```ts
import { builtinConnectors } from '@dolfinhos/connectors';
import { connectorTools } from '@dolfinhos/core';

const connectors = builtinConnectors(); // WhatsApp (Meta e Evolution), e-mail SMTP e busca na internet
createOrchestrator({ ..., capabilities: [...minhasAcoes, ...connectorTools(connectors, credentials)] });
createDolfinhos({ ..., credentials: { store: credentials }, connectors });
```

Para um conector próprio, use `defineConnector({ id, label, fields, test, tools })`: `test` recebe os dados e devolve `true` ou a mensagem para a pessoa; `tools` recebe `values(ctx)`, que lê os dados da empresa de quem pede. Endereços que a empresa digita (servidor SMTP, Evolution API) são recusados se apontam para a rede interna, e a Evolution só aceita https, sem seguir redirecionamento. As rotas são `GET /dolfinhos/connectors`, `POST /dolfinhos/connectors/:id/test`, `PUT /dolfinhos/connectors/:id` (testa e liga), `POST /dolfinhos/connectors/:id/enabled` e `DELETE /dolfinhos/connectors/:id`, só para quem administra; cada mudança vai para a auditoria, sem os segredos.

#### Receber mensagens pelo conector

Os conectores de WhatsApp e e-mail também respondem às mensagens que chegam. Cada mensagem vira uma conversa com o pod que a aplicação indica em `inboundPod`, e a resposta volta pelo mesmo canal, inclusive depois de uma aprovação na caixa. Sem `inboundPod` nada é recebido: as leituras rodam sozinhas, então quem escreve de fora nunca deve cair no assistente interno. Indique um pod de atendimento com poucas ações (o servidor separado já traz um que só consulta a base de conhecimento).

```ts
DolfinhosModule.forRoot({ ..., connectors, pods: () => ({ atendimento: podDeAtendimento }), inboundPod: 'atendimento', queue });
// main.ts: o WhatsApp da Meta assina o corpo cru
const app = await NestFactory.create(AppModule, { rawBody: true });
```

- **WhatsApp (Meta):** com a chave secreta do app preenchida, a aba Conectores mostra a URL de retorno (`/dolfinhos/inbound/whatsapp-cloud/<empresa>`), o token de verificação gerado pelo servidor e o campo `messages`, cada um com botão de copiar. A assinatura `X-Hub-Signature-256` é conferida no corpo cru.
- **Evolution API:** a URL já leva um token gerado (`?token=…`) e o evento é `MESSAGES_UPSERT`. Mensagens de grupo ficam de fora.
- **E-mail:** com o servidor IMAP preenchido, a caixa é lida a cada minuto pela fila (`queue` obrigatória), cada e-mail vira uma conversa própria e a resposta sai com `Re:` no mesmo fio. Remetentes automáticos (`no-reply`, `mailer-daemon`, avisos de devolução) são ignorados.

A rota `ALL /dolfinhos/inbound/:conector/:empresa` não usa login: quem confere a origem é o conector. Se a aplicação tem um guard global, libere `/dolfinhos/inbound/*`. Mensagens repetidas pelo provedor são respondidas uma vez só, a mesma pessoa continua a conversa (fora quando há um pedido esperando aprovação) e desligar o conector faz o webhook responder 404 e para a leitura da caixa.

### Servidor MCP (Claude, Gemini, Cursor…)

Além da camada de IA interna, o Dolfinhos pode expor a aplicação como um **servidor MCP** (Streamable HTTP em `POST /dolfinhos/mcp`) governado pelas mesmas capacidades, permissões, regras por empresa, preferências, base de conhecimento e auditoria — inclusive sem precisar de `pod` nem chave de LLM no servidor (quem roda o modelo é o Claude, Gemini ou Cursor conectado).

```ts
DolfinhosModule.forRoot({
  context: (req) => usuarioDaRequisicao(req),
  settings, audit, knowledge,
  // Opcional: pode usar junto com `pod` ou só com `mcp` (sem LLM no backend).
  mcp: {
    name: 'sistema-de-obras',
    readOnly: true, // atalho para liberar só consultas (análise de dados)
    instructions: 'Valores monetários estão em centavos. Sempre informe obra e período.',
    mode: 'direct', // ou 'catalog' (busca + execução para APIs com muitas rotas)
    resources: true, // expõe `knowledge` como MCP Resources (dolfinhos://knowledge/<id>)
    auditReads: true, // registra na auditoria do Studio tudo que o cliente MCP consultou
    prompts: [
      {
        name: 'analise_desvio_obra',
        description: 'Analisa desvios de prazo e orçamento de uma obra',
        args: { obraId: { description: 'ID da obra', required: true } },
        render: ({ obraId }) => `Consulte orçamento e medições da obra ${obraId} e aponte desvios.`,
      },
    ],
  },
  policies: [
    // Regras específicas para o canal MCP (também editáveis por empresa no Studio)
    { match: { channel: 'mcp', kind: 'delete' }, mode: 'deny', final: true },
  ],
})
```

Como o MCP respeita as políticas:
- **Canal `mcp`:** toda chamada MCP recebe `channel: 'mcp'`, então regras de política da aplicação e de cada empresa se aplicam com isolamento total.
- **Padrão seguro (`fail-closed`):** ações em modo `deny` ou `ask` não executam sozinhas pelo MCP; `read` é livre e alterações só passam quando uma regra (da aplicação ou da empresa, respeitando `tenantOverridable` e `final`) libera `mode: 'auto'` para `channel: 'mcp'`. Com `readOnly: true`, nada além de `read` fica visível ou executável.
- **Preferências da empresa:** `settings.instructions` (editadas no Studio) são somadas às `mcp.instructions` e enviadas no handshake `initialize`.
- **Fora do NestJS:** use `createMcpServer(...)` (ou `createDolfinhos({ ..., mcp })`) com `toFetchMcpHandler` / `toNodeMcpHandler`.

Para conectar a partir do Claude Code, Gemini CLI, Cursor ou outro cliente MCP:

```json
{
  "mcpServers": {
    "sistema-de-obras": {
      "url": "https://sua-api.com/dolfinhos/mcp",
      "headers": {
        "Authorization": "Bearer <token-do-usuario>"
      }
    }
  }
}
```

### Studio

Numa aplicação NestJS, o Studio já vem servido pelo módulo em `/dolfinhos/studio` (conversa, aprovações e administração). Para trocar o caminho ou desligar: `studio: { path: 'ia' }` ou `studio: false`. Para embutir as telas no frontend da própria aplicação:

```tsx
import { DolfinhosStudio, StudioProvider } from '@dolfinhos/studio';
import '@dolfinhos/studio/styles.css';

<StudioProvider endpoint="/dolfinhos" headers={() => ({ authorization: `Bearer ${token()}` })} navigate={navigate}>
  <DolfinhosStudio section={aba} onSectionChange={setAba} currency="USD" />
</StudioProvider>
```

O visual vem de variáveis CSS (`--dlf-font`, `--dlf-primary`, `--dlf-radius`…) que a aplicação redefine em `.dlf`. Cada tela também é exportada sozinha.

### Painel React

```tsx
<DolfinhosProvider endpoint="/dolfinhos" headers={() => ({ authorization: `Bearer ${token()}` })} context={{ cardId }}>
  <AgentPanel />
</DolfinhosProvider>
```

`useDolfinhos()` devolve as mensagens, o agente ativo e a aprovação pendente (com a frase legível de cada ação), e as funções `sendMessage`, `approveAction`, `rejectAction`, `stop` e `reset`.

Tabelas e gráficos que um operador mostrou chegam em `message.tools[i].artifact`. `<ArtifactView artifact={tool.artifact} />` desenha em SVG, sem dependências, com os dados numa tabela abaixo; as cores das séries vêm de `--dlf-series-1` a `--dlf-series-4`.

## Eventos SSE

| Evento | Payload |
| --- | --- |
| `run.started` | `{ sessionId, runId }` |
| `agent.active` | `{ agentId, agentName, fromAgentId?, reason? }` |
| `text.delta` | `{ agentId, chunk }` |
| `tool.calling` | `{ agentId, toolCallId, toolName, title?, args }` |
| `tool.approval_required` | `{ agentId, executionId, toolCallId, toolName, title?, args, description, summary? }` |
| `tool.result` | `{ agentId, toolCallId, toolName, title?, status: success \| error \| rejected, output, artifact? }` |
| `run.completed` | `{ status: completed \| awaiting_approval, usage, durationMs }` |
| `run.error` | `{ code, message }` |

### Avisos ao vivo entre instâncias

`GET /dolfinhos/stream` é um SSE com avisos curtos da empresa, de qualquer instância: `approvals.changed` e `board.changed` (com o id da tarefa). Os avisos não trazem conteúdo; a tela busca o resto pelas rotas de sempre, com as permissões de sempre. O Studio usa isso para atualizar a caixa de aprovações e o quadro sozinho, e recarrega tudo ao reconectar. Com uma instância só, o padrão em memória basta. Com várias, use o `LISTEN/NOTIFY` do Postgres, sem Redis:

```ts
DolfinhosModule.forRoot({ bus: createPostgresEventBus({ client: pool }) });
```

Cada processo com alguém ouvindo segura uma conexão do pool e reconecta sozinho se ela cair. Fora do Nest: `dolfinhos.watch(tenantId)` devolve o fluxo para `sendNodeResponse` ou `toResponse`.

## Segurança

- **Nada vem do frontend como autorização.** Tenant, usuário e papéis vêm do contexto montado no servidor; o contexto da tela é só informativo.
- **Sessões têm dono.** Sessão de outra pessoa responde 404.
- **Uma execução por vez em cada sessão.** Ela é reservada por versão e por um lease, então dois cliques em "Aprovar" executam a ação uma vez só.
- **Regras `final` encerram a decisão.** Use-as para o que nenhuma empresa pode afrouxar; `canExecute` já é final.
- **As credenciais do usuário ficam no servidor.** Elas só autenticam as chamadas à própria API: não entram no prompt nem na auditoria.
- **Saídas grandes e histórico longo são cortados,** sem separar uma ação do seu resultado.
- **Conteúdo de terceiros é entrada não confiável.** Nome de lead e corpo de e-mail podem chegar ao prompt. O que muda dados deve perguntar.
- **Bots e automações agem como ator de serviço,** com conversas separadas das pessoas (mesmo id não divide sessão) e as permissões do usuário técnico. Um bot de cliente deve ter tools presas à conversa aberta, nunca o catálogo inteiro.
- **A caixa de aprovações só decide pedidos de atores de serviço da mesma empresa.** Pedidos do painel continuam com a pessoa que conversa.
- **Memória e documentos são dados, não instruções.** Chegam ao modelo cercados e com esse aviso; o que um cliente contou não vira compromisso da empresa. Mesmo assim, revise a memória no Studio de vez em quando: é texto que veio de fora.
- **Documentos sem público definido ficam internos.** Só os marcados como `all` chegam a um bot de cliente.
- **Chaves de API das empresas ficam criptografadas e só no servidor.** Nenhuma rota devolve a chave; o segredo que as protege fica no ambiente.

## Desenvolvimento

Requer Node 22+ e pnpm.

```bash
pnpm install
```

```bash
pnpm build
```

```bash
pnpm test
```

Os testes usam um modelo simulado e não precisam de chave de API. Os de Postgres rodam com `DOLFINHOS_TEST_DATABASE_URL` apontando para um banco descartável:

```bash
docker run --rm -d --name dolfinhos-pg-test -e POSTGRES_PASSWORD=test -p 55432:5432 postgres:17-alpine
```

```bash
DOLFINHOS_TEST_DATABASE_URL=postgresql://postgres:test@localhost:55432/postgres pnpm test
```

Para testar num app antes de publicar, `scripts/pack-into.sh <backend> [frontend]` gera os tarballs em `<app>/vendor/dolfinhos/` e instala como dependência `file:`.

### Publicar

Os pacotes saem com pnpm, que troca as dependências `workspace:^` pela versão publicada. O escopo `@dolfinhos` precisa existir como organização no npm e você precisa estar logado nela (`npm login`).

```bash
pnpm release:check
```

```bash
pnpm release
```

O primeiro compila, testa e simula a publicação; o segundo publica de verdade, incluindo o atalho `dolfinhos` (sem escopo), que depende de `@dolfinhos/cli` na mesma versão. Todos os pacotes sobem juntos de versão. Uma pasta fora do git no repositório trava a checagem do pnpm: confira o `git status` antes. Logo depois de publicar, o npm pode levar alguns minutos para mostrar a versão nova; até lá, o `init` falha na instalação sem alterar o projeto.

## Roadmap

- **Fase A (feita):** capacidades descobertas, políticas em camadas e por empresa, atores e canais, cliente usável em qualquer lugar, auditoria, CLI.
- **Fase B (feita):** orquestrador que monta agentes sob demanda, busca de capacidades e aprovação de plano inteiro.
- **Fase C (feita):** bots de cliente com ator de serviço, caixa de aprovações, eventos com gatilhos da aplicação e automações escritas pela empresa.
- **Fase D (feita):** base de conhecimento, memória de longo prazo, uso e custos com limite mensal, Studio de administração e pacotes prontos para o npm.
- **Fase E (feita):** operadores cadastrados por empresa, com rosto, função e restrições; o chefe aciona e propõe operadores; aba Operadores no Studio.
- **Fase F (feita):** `@dolfinhos/connectors` com internet protegida contra SSRF, importador OpenAPI, cliente MCP, WhatsApp (API oficial e Evolution API), e-mail (envio por SMTP, leitura e resposta por IMAP) e OAuth2 por empresa com renovação automática (Google, Microsoft e outros).
- **Fase G (feita):** memória de processos: procedimentos, restrições (com bloqueio garantido), preferências e episódios automáticos, por empresa, operador, pessoa ou cliente, com revisão no Studio e `pgvector` opcional.
- **Fase H (feita):** agenda por empresa e operador, fila durável no Postgres com repetição e idempotência, worker, quadro de tarefas e missões entre operadores e pessoas, avisos ao vivo entre instâncias (`LISTEN/NOTIFY`) e limites por operador.
- **Fase I (feita):** consultas de análise com tabelas e gráficos na conversa, painel de cada operador, OpenTelemetry, relatórios agendados e avaliações (`dolfinhos eval`).
- **Fase J (feita):** servidor separado com OpenAPI para Java e outras linguagens (imagem Docker e `docker compose`), Studio em `/studio`, diferença de capacidades entre subidas, assistente de conectores e descoberta para Express, Fastify e Next.js. Detalhes em [docs/proposta-operadores-virtuais.md](docs/proposta-operadores-virtuais.md).
- **Fase K (em andamento):** instalação em um comando. Feito para NestJS: `npx dolfinhos init` (instala, configura, registra o módulo e grava a chave), `dolfinhos doctor`, `defineDolfinhos`, `postgresStores` e o Studio servido pelo módulo em `/dolfinhos/studio`. Falta: o `init` para Express, Fastify e Next.js.

## Licença

MIT
