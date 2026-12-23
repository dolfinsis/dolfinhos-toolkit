# Proposta: operadores virtuais

Rascunho para discussão, de 04/12/2026. As fases E, F e G estão implementadas na branch `feat/operadores`, e a H em parte; o resto ainda não.

## A ideia em uma frase

O sistema começa com **um operador** (o chefe). Conforme a necessidade, ele **propõe** novos operadores, ou uma pessoa com permissão os **cria** no Studio. Cada operador tem nome, rosto (só a cabeça), função, ferramentas, memória e restrições. Todos agem por conectores (a própria aplicação, WhatsApp, e-mail, ferramentas comerciais e financeiras, internet) e passam pelas mesmas políticas, aprovações e auditoria que já existem.

## O que já existe e serve de base

A versão 0.4.0 já entrega a parte difícil, a governança:

| Já existe | Onde |
|---|---|
| Capacidades descobertas das rotas, com tipo e risco | `nestjs/capabilities.ts`, `discovery.ts` |
| Políticas em camadas: app, tool, empresa, `final`, `tenantOverridable` | `core/policy.ts` |
| Atores (pessoa ou serviço) e canais | `core/tool.ts` |
| Orquestrador que cria especialistas **temporários** (só valem durante um pedido) | `core/orchestrator.ts` |
| Bots, caixa de aprovações, eventos e automações em linguagem natural | `server/client.ts` |
| Base de conhecimento (full-text), fatos por pessoa (até 50) | `core/knowledge.ts`, `memory-tools.ts` |
| Uso, custo e limite mensal; chave de API própria por empresa; roteador de modelos | `core/usage.ts`, `models.ts`, `providers` |
| Servidor MCP (a aplicação **exposta** para Claude, Cursor e outros) | `server/mcp.ts` |
| Studio e painel React sem visual próprio | `studio`, `react` |

## O que falta para a visão

1. **Operadores persistentes.** Hoje um agente existe só no código (`createPod`) ou só durante um pedido (`delegar_tarefa`). Não há agente como **registro no banco**, criado por empresa e editável no Studio.
2. **Rosto.** Não existe nenhuma representação visual do agente.
3. **Conectores de saída.** O toolkit só chama a própria aplicação. Não chama WhatsApp, e-mail, APIs de terceiros, servidores MCP externos nem a internet.
4. **Adaptação além do NestJS.** A descoberta automática lê só controllers NestJS. Uma aplicação em Express, Laravel, Django ou Spring fica de fora.
5. **Memória de processos e restrições.** Há fatos sobre pessoas, mas não "como fazemos X" (procedimentos), "nunca faça Y" (restrições aprendidas), preferências por pessoa nem resumo do que aconteceu antes (episódios). A busca é só por palavra, sem semântica.
6. **Proatividade.** Tudo começa com uma mensagem ou um evento. Não há agenda ("todo dia às 8h"), missão de longa duração nem fila durável.
7. **Capacidade analítica.** Não há consulta de dados agregados, gráfico nem relatório agendado.
8. **Escala horizontal.** A execução, os eventos SSE e as automações rodam no processo. Com várias instâncias, não há fila nem distribuição de eventos.

## Proposta por fases

As fases A a D do README estão feitas. A proposta continua de E em diante, cada fase entregável e publicável sozinha.

### Fase E: operadores persistentes e rosto

**Registro de operadores** (`AgentStore`, com implementação em memória e em Postgres):

```ts
interface OperatorDefinition {
  id: string; tenantId: string;
  name: string;                 // "Marina"
  role: string;                 // "Atendimento N1"
  persona: string;              // tom, jeito de falar
  avatar: AvatarSpec;           // rosto (ver abaixo)
  modelRole: string;            // papel no roteador de modelos ('assistente', 'analista'…)
  capabilities: CapabilitySelector[]; // por tag e entidade, não por nome: funcionalidades novas entram sozinhas
  connectors: string[];         // quais conectores pode usar
  restrictions: string[];       // "nunca prometa prazo"
  status: 'active' | 'paused' | 'proposed' | 'archived';
  createdBy: { type: 'user' | 'operator'; id: string };
  version: number;              // cada edição gera versão; dá para voltar
}
```

- **Sempre começa com um.** `dolfinhos init` cria o operador-chefe. Ele usa o orquestrador atual.
- **O chefe propõe, uma pessoa aprova.** Uma tool nova, `propor_operador`, cria o registro como `proposed` e leva para a caixa de aprovações. Um operador nunca cria outro ativo sozinho e nunca dá a ele mais permissão do que tem.
- **Pessoas criam no Studio,** com o `canManage` atual (ou um `canManageOperators` próprio).
- **Delegação para operadores fixos.** O orquestrador passa a escolher entre especialistas temporários **e** operadores cadastrados.
- **Pausa geral.** Um operador `paused` não roda; pausar a empresa inteira para todos de uma vez.

**Rosto** (pacote novo `@dolfinhos/avatar`, sem dependências):

- Rosto em **SVG gerado** a partir de um `AvatarSpec` (forma e cor): uma forma arredondada em contorno grosso (quadrado, aba, círculo, cápsula, ovo, seixo, hexágono, gota), com dois olhos ovais e uma abertura no alto à direita onde fica o sinal, um ponto que pulsa quando o operador trabalha ou espera aprovação. **Sem boca:** toda expressão vem dos olhos. Uma cor por rosto, com degradê suave, só de uma paleta que contrasta com fundo branco. O mesmo seed gera sempre o mesmo rosto, então não precisa de imagem nem de serviço externo.
- **Expressões ligadas aos eventos SSE que já existem:** parado (piscando), pensando (`run.started`), falando (`text.delta`), usando ferramenta (`tool.calling`), esperando aprovação, feliz (concluído), erro.
- Editor no Studio; o componente `<OperatorHead>` vai para o painel React.
- Animação curta, que respeita `prefers-reduced-motion`.

### Fase F: conectores

> **Revisão (21/12/2026):** WhatsApp, e-mail, OAuth2 e busca na internet saíram do toolkit. O Dolfinhos é a camada de IA da aplicação: canais e autenticação são dela. A aplicação envia pelas próprias capacidades e repassa o que recebe com `inbound.receive`; ficam o importador OpenAPI, a descoberta de rotas e o cliente MCP.
>
> **Situação (04/12/2026):** implementada em `@dolfinhos/connectors`: cliente MCP, importador OpenAPI, internet (`internet_buscar` e `internet_ler_pagina`, com proteção contra SSRF), WhatsApp (API oficial da Meta e Evolution API, com o contrato `ChannelMessage`) e-mail (SMTP e IMAP, com XOAUTH2 para Gmail e Microsoft 365) e OAuth2 por empresa, com PKCE e renovação automática do token no cofre.

Um contrato único para tudo que fica fora da aplicação:

```ts
interface Connector {
  id: string;                         // 'whatsapp', 'email', 'gtm'…
  credentials: CredentialSchema;      // usa o cofre criptografado que já existe
  tools?: DolfinhosTool[];            // saída: o que o operador pode fazer
  inbound?: InboundHandler;           // entrada: webhook → conversa ou evento
  verify?: (req) => boolean;          // assinatura do webhook
}
```

Prioridade de conectores, do que mais destrava para o que menos:

1. **Cliente MCP.** Consumir qualquer servidor MCP externo como capacidades, passando pelas mesmas políticas. É o atalho para "qualquer tecnologia": muitas ferramentas comerciais e financeiras já publicam servidor MCP.
2. **Importador OpenAPI.** Aponta para a especificação de uma API (sua ou de terceiros) e cada operação vira capacidade, com tipo e risco deduzidos do verbo, como o NestJS já faz. Isso cobre sistemas financeiros e a API do Google Tag Manager sem código específico.
3. **HTTP genérico e webhooks** para o resto.
4. **Mensageria normalizada.** Um contrato `ChannelMessage` (contato, texto, mídia, ids) e adaptadores por provedor. Trocar de provedor de WhatsApp vira trocar o adaptador; o operador não muda. Começar pelos provedores que você usa no service desk.
5. **E-mail:** IMAP/SMTP genérico primeiro; Gmail e Microsoft 365 via OAuth depois.
6. **OAuth2** no cofre de credenciais (Google, Microsoft, ferramentas comerciais), com renovação automática do token.

**Internet** (`webSearch` e `webFetch`):

- O provedor de busca é plugável.
- **Proteção contra SSRF:** bloqueia IPs internos, `localhost` e metadados de nuvem; segue redirecionamentos conferindo cada destino.
- Domínios permitidos e bloqueados por empresa; limite de tamanho e tempo.
- Todo conteúdo da web chega ao modelo **marcado como não confiável**, como já acontece com e-mail e memória.

### Fase G: memória v2

| Tipo | Exemplo | Quem grava | Como vira comportamento |
|---|---|---|---|
| Fatos (já existe) | "Cliente prefere ligação" | Operador, com aprovação | Prompt |
| **Procedimentos** | "Reembolso: conferir NF → abrir chamado → avisar financeiro" | Operador propõe ao terminar uma tarefa com vários passos; pessoa aprova | Busca antes de planejar; vira plano sugerido |
| **Restrições** | "Nunca enviar boleto por WhatsApp" | Pessoa, ou operador propõe depois de uma recusa | Prompt **e**, quando dá, regra de política (`deny`), que é garantida |
| **Preferências** | "Fulano quer resumo em tópicos" | Pessoa ou operador | Prompt, por pessoa |
| **Episódios** | Resumo do que foi feito na semana com o cliente X | Automático, ao fim de cada execução | Busca quando o assunto volta |

- **Escopos:** operador, pessoa, cliente e empresa, com a mesma separação de público (`internal`/`all`) da base de conhecimento.
- **Busca híbrida:** full-text (já existe) + `pgvector` **opcional**. Sem a extensão, continua funcionando só com full-text.
- **Higiene:** validade, consolidação de duplicados e revisão no Studio.

> **Situação (04/12/2026):** implementada. Core: `processMemoryTools` (`consultar_memoria`, `propor_memoria`), `processMemoryPrompt` e `restrictionRules`; servidor e NestJS: rotas `/dolfinhos/memory-items`, restrições como `deny` em toda execução e episódios em `episodes`; Postgres: `createPostgresMemoryItemStore` com `pgvector` opcional; Studio: aba Memória com revisão de propostas. Os episódios são montados sem chamar o modelo (pedido, ações feitas e resposta).

### Fase H: proatividade e escala

- **Agenda por operador:** "todo dia útil às 8h, revise chamados parados há 48h". Roda como ator de serviço; o que pede aprovação vai para a caixa.
- **Missões:** objetivo com prazo, quebrado em tarefas, com ponto de retomada. O operador acompanha e relata.
- **Quadro de tarefas compartilhado** entre operadores e pessoas: atribuir, escalar para humano, transferir entre operadores.
- **Fila durável** plugável (Postgres primeiro, como `pg-boss`, para não exigir Redis): execuções de bot, automação e agenda saem do processo HTTP, com repetição e idempotência nos webhooks de entrada.
- **Várias instâncias:** eventos SSE distribuídos por `LISTEN/NOTIFY` do Postgres (Redis opcional).
- **Limites por operador:** chamadas por minuto, custo diário, máximo de ações por execução.

> **Situação (04/12/2026):** implementada. Agenda por empresa e operador (cron de 5 campos com fuso, editada no Studio), fila durável (`JobQueue`, em memória e no Postgres com `for update skip locked`, repetição e chave de idempotência) e worker (`startWorker`, ligado sozinho no NestJS). `emit` e `enqueueChat` enfileiram quando há fila. Quadro de tarefas e missões (`TaskStore`, em memória e no Postgres): o worker roda as tarefas abertas de operadores como serviço, com ponto de retomada e relatos; o que precisa de alguém volta como "esperando uma pessoa"; aba Tarefas no Studio. Avisos ao vivo entre instâncias (`EventBus`, em memória e no Postgres com `LISTEN/NOTIFY`, rota `/dolfinhos/stream`; o Studio atualiza aprovações e quadro sozinho). Limites por operador no cadastro: ações por vez (contadas na execução), chamadas por minuto e custo em 24 h (conferidos ao acionar, com o uso registrado por operador).

### Fase I: análise e observabilidade

> **Situação (04/12/2026):** implementada. Consultas de análise declaradas pela aplicação (`defineQuery`, `analysisTools`), filtradas pela empresa no servidor, e artefatos (tabela e gráfico de barras, linhas ou pizza) no `tool.result`, guardados no histórico e desenhados pelo `ArtifactView` do pacote React. Painel de cada operador na aba Operadores (ações, aprovação, barradas, erros, tarefas concluídas, tempo médio e custo; rota `/dolfinhos/operators/stats`), com o operador gravado na auditoria e no uso. OpenTelemetry por `tracer` (spans `invoke_agent` e `execute_tool`, sem entradas nem saídas, sem dependência do pacote). Relatórios agendados: tarefa da agenda com `report: true` guarda texto e gráficos (`ReportStore`, em memória e no Postgres), avisa as telas, chama `onReport` para a aplicação enviar e aparece na aba Relatórios do Studio. Avaliações (`dolfinhos eval record` e `run`): uma conversa gravada vira teste de regressão, repetida com as respostas da IA e os resultados das ações gravados, sem chamar a IA nem rodar nada; aponta regra que passou a barrar, parâmetro que mudou e ação que sumiu, e sai com código 1 para o CI.

- **Camada de dados para análise:** a aplicação declara consultas ou visões permitidas, filtradas por empresa no servidor. O operador consulta por elas, nunca escreve SQL livre no banco.
- **Saída rica:** evento SSE novo `artifact` (tabela, gráfico, relatório), renderizado pelo painel.
- **Relatórios agendados** (usa a agenda da fase H).
- **Painel de cada operador:** tarefas concluídas, taxa de aprovação e recusa, custo, tempo médio e erros.
- **OpenTelemetry** nas execuções e chamadas de ferramenta.
- **Avaliações:** conversas gravadas que viram teste de regressão (`dolfinhos eval`), rodando com o modelo simulado que já existe nos testes.

### Fase J: instalação em qualquer stack

- **Modo servidor separado** (`dolfinhos serve`, imagem Docker): para backends que não são Node. A aplicação é descrita por OpenAPI; o Dolfinhos roda ao lado com Postgres. Isso amplia o público mais do que qualquer outro item.
- **Descoberta para Express, Fastify e Next.js,** além do NestJS.
- **Diferença de capacidades ao subir:** o que entrou, saiu ou mudou de risco vai para a auditoria e para um aviso no Studio. Operadores cujas capacidades sumiram ficam sinalizados. Em CI, `dolfinhos generate --check` falha se o arquivo de capacidades ficou desatualizado.
- **`docker compose` pronto** (app de exemplo + Postgres com pgvector) e migrações num comando só.
- **Assistente de conectores no Studio:** escolher, colar a credencial, testar, ligar.

> **Situação (04/12/2026):** implementada. Servidor separado (`@dolfinhos/standalone`, imagem Docker e `docker compose` com Postgres), configurado por variáveis de ambiente. As ações vêm do OpenAPI 3 da aplicação e chamam a API com o Authorization e o cookie da própria pessoa; agenda, bots e operadores usam um token de serviço com o cabeçalho da empresa. A pessoa é identificada por JWT (segredo HS* ou JWKS com RS/PS/ES/EdDSA, sem dependência nova, com `exp` obrigatório e troca de algoritmo recusada) ou por um endpoint `/me` da aplicação. Tabelas criadas ao subir; sem Postgres, para com mensagem clara. Studio pronto em `/studio` (React e telas num arquivo só, gerado no build; o login chega pelo `#token=` vindo do menu da aplicação, ou pelo cookie no mesmo domínio; CSP estrita e sem embutir em outro site). Diferença de capacidades ao subir (`CatalogStore`, em memória e no Postgres): o que entrou, saiu ou mudou de tipo, risco ou parâmetros vai para o log e para um aviso na aba Operadores, com os operadores que perderam ações marcados; fica fora da auditoria porque as capacidades são da aplicação, não de uma empresa. `dolfinhos generate --check` para o CI. Assistente de conectores na aba Conectores do Studio: a empresa escolhe (WhatsApp pela Meta ou pela Evolution API, e-mail SMTP, busca na internet), cola a credencial, testa no provedor e liga; os dados ficam no cofre criptografado, segredos voltam só pelo final, as ações aparecem só para a empresa que ligou e hosts digitados que apontam para a rede interna são recusados. No servidor separado, os conectores entram sozinhos quando há `DOLFINHOS_SECRET`. Descoberta para Express (4 e 5, com Routers montados), Fastify (gancho `onRoute`, aproveitando os JSON Schemas) e Next.js (App Router, lido no build por `dolfinhos openapi --next`): as rotas viram OpenAPI 3, entregue ao servidor separado numa rota protegida pelo token de serviço; login, cadastro, webhooks e caminhos com curinga ficam de fora, e `x-dolfinhos` ajusta tipo, risco ou esconde. O Pages Router do Next.js não entra (não diz os métodos). Receber pelo Studio: WhatsApp (Meta, com a assinatura conferida no corpo cru, e Evolution, com token gerado) por webhook público em `/dolfinhos/inbound/:conector/:empresa`, e e-mail lido por IMAP a cada minuto pela fila; a aba Conectores mostra a URL e os tokens para copiar. Cada mensagem vira uma conversa com o pod de atendimento (`inboundPod`, obrigatório: sem ele nada é recebido) e a resposta volta pelo mesmo canal, também depois de uma aprovação. Entregas repetidas viram um job só; quem responde é sempre o ator de serviço do conector, então um `meta` montado numa conversa comum não envia nada. O teste com Postgres de verdade e a construção da imagem não rodaram aqui (sem Docker nem Postgres na máquina).

## Segurança que acompanha cada fase

- Um operador **nunca** cria outro operador, regra ou conector ativo sem aprovação humana. A permissão herdada é sempre igual ou menor que a de quem cria.
- Todo conteúdo de conector (mensagem de WhatsApp, e-mail, página da web, retorno de MCP externo) é **entrada não confiável**. Ação que muda dados a partir dele pergunta, a menos que a regra libere.
- Webhooks de entrada sempre com verificação de assinatura e idempotência.
- Credenciais de conectores no cofre atual (AES-256-GCM, por empresa e provedor); nunca no prompt nem na auditoria.
- Pausa por operador, por conector e por empresa.
- LGPD: exportar e apagar tudo de uma pessoa (fatos, episódios, sessões); mascarar CPF, cartão e telefone na auditoria quando configurado.

## Ordem sugerida

1. **E (operadores + rosto):** é a fundação. Tudo depois pendura no registro de operadores.
2. **F, começando por cliente MCP + OpenAPI + web:** abre o maior número de integrações com o menor código. WhatsApp e e-mail entram logo depois, no contrato de mensageria.
3. **G (memória v2):** é onde o ganho de produtividade aparece com o tempo.
4. **H, I e J,** na ordem em que a escala ou a venda pedirem.

## Decisões (04/12/2026)

- **Começar pela fase E** (operadores + rosto).
- **Stacks:** NestJS **e Java**. O modo servidor separado com OpenAPI (fase J) deixa de ser opcional: é o caminho para Java e deve vir logo depois dos conectores básicos.
- **WhatsApp:** Evolution API e a Cloud API oficial da Meta são os dois primeiros adaptadores do contrato de mensageria.
- **Rosto:** forma arredondada em contorno grosso, em várias formas e cores, **só com olhos ovais, sem boca**, e um sinal na abertura do contorno. As expressões faciais vêm dos olhos. O desenho segue a skill `logo-design` (decidido em 04/12/2026, depois de testar robôs com tela, golfinhos e formas livres).

## Decisões em aberto

- Quais provedores de e-mail usar primeiro.
- Operadores definidos só no banco (Studio) ou também no código, com o banco por cima, como as políticas.
