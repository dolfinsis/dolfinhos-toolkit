# @dolfinhos/standalone

> Parte interna do toolkit: não é publicada sozinha.

O Dolfinhos como servidor separado, para aplicações que não são Node: Java (Spring), .NET, Go, Python, PHP. A aplicação é descrita pelo OpenAPI dela; o Dolfinhos roda ao lado, com Postgres, e oferece o mesmo que a integração com NestJS: chat, operadores, aprovações, regras por empresa, memória, agenda, relatórios, auditoria, uso e avaliações.

## Como funciona

- **Ações:** cada operação do OpenAPI vira uma ação da IA. O verbo diz o tipo (GET consulta, POST cria, PUT/PATCH altera, DELETE exclui), então as regras de aprovação já valem: consultar é livre, o resto pergunta.
- **Permissões continuam na aplicação:** cada ação chama a API com o `Authorization` e o `cookie` da própria pessoa. O que ela não pode fazer na aplicação, a IA também não faz por ela.
- **Quem está pedindo:** o Dolfinhos confere o JWT da aplicação (segredo compartilhado ou JWKS do provedor de login) ou pergunta a um endpoint da aplicação (`/me`). O token precisa ter validade (`exp`); `none` e troca de algoritmo são recusados.
- **Agenda, bots e tarefas de operadores** chamam a aplicação com `APP_SERVICE_TOKEN` e o cabeçalho da empresa (`x-tenant-id`). A aplicação só deve aceitar esse cabeçalho junto com o token de serviço.

## Subir com Docker

```bash
cp packages/standalone/docker-compose.example.yml packages/standalone/docker-compose.yml
cp packages/standalone/.env.example packages/standalone/.env   # preencha
cd packages/standalone && docker compose up -d
```

Ou só a imagem (da raiz do repositório): `docker build -f packages/standalone/Dockerfile -t dolfinhos .`

Sem Docker, no repositório: `pnpm build` e `node packages/standalone/dist/bin.js`, com as variáveis no ambiente. As tabelas são criadas ao subir. `GET /health` responde `{ "ok": true }`.

## Variáveis

| Variável | Para quê |
|---|---|
| `DATABASE_URL` | Postgres (obrigatório). |
| `PORT` | Padrão: 4000. |
| `APP_OPENAPI_URL` | O OpenAPI 3 em JSON (no Spring com springdoc: `/v3/api-docs`; em Express, Fastify e Next.js, a rota com `openApiFromRoutes`, veja o README principal). Buscado com o `APP_SERVICE_TOKEN`. |
| `APP_BASE_URL` | Endereço da API, se o OpenAPI não trouxer um absoluto em `servers`. |
| `APP_SERVICE_TOKEN` | Token das chamadas de agenda, bots e operadores. |
| `APP_TENANT_HEADER` | Cabeçalho da empresa nessas chamadas. Padrão: `x-tenant-id`. |
| `APP_INCLUDE_TAGS` | Só estas etiquetas do OpenAPI viram ações (vírgula). |
| `APP_READ_ONLY` | `true`: só consultas, para começar com segurança. |
| `APP_DESCRIPTION` | Uma frase sobre a aplicação, para o assistente. |
| `AUTH_JWT_SECRET` / `AUTH_JWKS_URL` / `AUTH_INTROSPECT_URL` | Um deles: como identificar a pessoa. |
| `AUTH_ISSUER`, `AUTH_AUDIENCE` | Conferidos no JWT, se informados. |
| `AUTH_CLAIM_USER`, `AUTH_CLAIM_TENANT`, `AUTH_CLAIM_ROLES` | Onde ler cada dado (aceita `realm_access.roles`). Padrões: `sub`, `tenant_id`, `roles`. **Se a aplicação atende várias empresas, informe `AUTH_CLAIM_TENANT`:** com ela, token sem empresa é recusado (401); sem ela, quem chega sem empresa divide regras, memória e aprovações com os outros nessa situação. |
| `ADMIN_ROLES` | Perfis que administram (regras, operadores, auditoria). Padrão: `ADMIN`. |
| `CORS_ORIGINS` | Front-ends que chamam o Dolfinhos direto do navegador. |
| `APP_PUBLIC_URL` | Endereço da aplicação para o botão "Voltar" do Studio. |
| `STUDIO_ENABLED` | `false` desliga a página `/studio`. Padrão: ligada. |
| `AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL` | Chave da plataforma (`deepseek`, `anthropic` ou `openai`). |
| `DOLFINHOS_SECRET` | Criptografa as chaves de IA que cada empresa cadastra no Studio (32+ caracteres). |

Falta algo obrigatório ou há combinação inválida: o servidor não sobe e lista tudo o que falta de uma vez.

## Studio pronto em `/studio`

A administração da IA (aprovações, tarefas, relatórios, operadores, regras, automações, conhecimento, memória, custos, modelo e auditoria) vem pronta em `/studio`, sem nada para instalar no front-end. Ponha no menu da aplicação um link para `https://<dolfinhos>/studio#token=<o JWT da pessoa>`: o que vem depois do `#` não vai ao servidor nem aparece em logs, e a página guarda o token só naquela aba e o tira do endereço. Com sessão por cookie no mesmo domínio, basta `/studio`.

Só quem tem um perfil de `ADMIN_ROLES` vê o Studio; os outros veem "Sem permissão". Token vencido ou inválido leva a "Entre pela aplicação", com o botão de voltar para `APP_PUBLIC_URL`. A página só fala com o próprio servidor e não pode ser embutida em outro site (CSP com `frame-ancestors 'none'`).

## No front-end (React)

Para embutir o chat ou o Studio no front-end da aplicação, os componentes são os mesmos da integração com NestJS, apontando para o endereço do Dolfinhos e mandando o token da pessoa:

```tsx
<DolfinhosProvider endpoint="https://dolfinhos.loja.exemplo/dolfinhos" headers={() => ({ authorization: `Bearer ${token()}` })}>
<StudioProvider endpoint="https://dolfinhos.loja.exemplo/dolfinhos" headers={() => ({ authorization: `Bearer ${token()}` })}>
```

Lembre de pôr o endereço do front-end em `CORS_ORIGINS`.

## No Spring

- springdoc (`org.springdoc:springdoc-openapi-starter-webmvc-ui`) publica o OpenAPI em `/v3/api-docs`. Dê `operationId` e `summary` claros às operações: viram o nome e a descrição das ações. Use `@Tag` para agrupar e `APP_INCLUDE_TAGS` para escolher.
- Com Spring Security + JWT (Keycloak, Auth0, Cognito), use `AUTH_JWKS_URL` com o mesmo provedor.
- Com sessão por cookie, exponha um `GET /api/me` que devolve `{ "id", "tenantId", "roles" }` e use `AUTH_INTROSPECT_URL` com `AUTH_CLAIM_USER=id` e `AUTH_CLAIM_TENANT=tenantId`. Sirva o Dolfinhos no mesmo domínio da aplicação (proxy reverso em `/dolfinhos`), senão o navegador não manda o cookie; no front-end, passe `credentials="include"` ao `DolfinhosProvider`.
- Para o token de serviço, aceite `APP_SERVICE_TOKEN` num filtro que lê `x-tenant-id` só quando esse token vem junto.
