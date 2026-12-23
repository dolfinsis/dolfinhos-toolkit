# Getting started

Dolfinhos supports NestJS, Python (FastAPI) and Java (Spring Boot). In all three you install one package, say who the user is and which model to use, and the AI starts calling the routes you already have, signed in as that person.

## What you need

| | NestJS | Python (FastAPI) | Java (Spring Boot) |
| --- | --- | --- | --- |
| Install | `npx dolfinhos@latest init` | `pip install dolfinhos` | `dolfinhos-spring-boot-starter` in `pom.xml` |
| Say who the user is | `context` | `user` | `DolfinhosUserResolver` bean |
| An AI model and its key | `model` | `provider`, `api_key`, `model` | `dolfinhos.provider`, `api-key`, `model` |
| Where actions come from | your controllers | FastAPI's OpenAPI | springdoc |
| Postgres, to keep the data | `stores` | `database_url` | `dolfinhos.database-url` |

Without Postgres, everything stays in memory and disappears on restart. That is fine for trying it out, but not for production.

Everything else is optional. Add operators, memory, a knowledge base or schedules when you need them.

To see it working before you touch your own application, run the [example CRM](../examples/crm/README.md).

## NestJS

In your application's folder:

```bash
npx dolfinhos@latest init
```

The command:

1. detects your project and package manager;
2. asks for the provider (DeepSeek, Claude or ChatGPT) and the key;
3. installs the package;
4. creates `src/dolfinhos.config.ts` and registers `DolfinhosModule` in your `AppModule`;
5. saves the key in `.env` and checks that `.env` is in `.gitignore`.

Use `--yes` to accept the defaults without questions. Then start your application and open the Studio:

```
http://localhost:3000/dolfinhos/studio
```

You can chat with the assistant and approve actions there. People with one of the `adminRoles` (default `ADMIN`) also manage rules, operators and the audit log; everyone else sees only the chat. If your login uses tokens, pass yours in the address: `.../dolfinhos/studio#token=<token>`. With `app.setGlobalPrefix('api')`, the addresses start with `/api/dolfinhos`.

### Check the setup

With the application running, this checks the Studio, the login, the actions it found and the model's answer:

```bash
npx dolfinhos doctor --url http://localhost:3000/dolfinhos --token <admin token>
```

Each problem comes with what to change.

### The configuration

The generated file uses `defineDolfinhos`. It needs two things: who the user is (`context`, which reads the `req.user` your guard fills in) and which model to use.

```ts
import { anthropicProvider } from 'dolfinhos';
import { defineDolfinhos } from 'dolfinhos/nestjs';

export const dolfinhosConfig = defineDolfinhos({
  appName: 'crm',
  context: (req) =>
    req.user
      ? {
          actor: { type: 'user', id: String(req.user.id), tenantId: req.user.companyId, roles: req.user.roles },
          tenantId: req.user.companyId,
          userId: req.user.id,
        }
      : null,
  adminRoles: ['ADMIN'],
  model: anthropicProvider().model(process.env.ANTHROPIC_API_KEY ?? '', 'claude-sonnet-5-5'),
});
```

**If your application serves more than one company, always set `tenantId`.** Users who arrive without one share rules, memory and approvals with each other.

It sets up the assistant (with operators, knowledge base, memory and task board), the default rules and the Studio. You can override any of it with the options of `DolfinhosModule.forRoot`.

### Keep the data in Postgres

Without `stores`, everything stays in memory, and the module warns you in the log. To use Postgres, install `pg` and add:

```ts
import { postgresStores } from 'dolfinhos';
import { Pool } from 'pg';

stores: postgresStores(new Pool({ connectionString: process.env.DATABASE_URL })),
```

If your project already has a `DATABASE_URL`, `init` asks whether to use it and writes this for you.

### How routes become actions

On startup, the module reads your controllers and turns each authenticated route into an action. The fields come from what the body and the query already declare: `class-validator` or `@nestjs/swagger` DTOs, or Zod schemas ([what is read](capabilities.md#what-the-ai-sees-of-each-route-nestjs)). Public routes, SSE and uploads are left out.

To give the actions readable names and descriptions, run this with the application up:

```bash
npx dolfinhos generate --url http://localhost:3000/dolfinhos --token <admin token>
```

The result goes to `dolfinhos.capabilities.json`, for your team to review and commit. Each text the AI wrote comes with `"reviewed": false`. Check it and delete that line. Running the command again only describes what is new and keeps what you edited.

## Python (FastAPI)

```bash
pip install dolfinhos
```

```python
Dolfinhos(app, user=current, provider="anthropic", api_key=os.environ["ANTHROPIC_API_KEY"], model="claude-sonnet-5-5")
```

The engine comes in the package and starts with your application. The Studio is at `/dolfinhos/studio`. The [Python guide](../python/README.md) has the full steps.

## Java (Spring Boot)

```xml
<dependency>
  <groupId>com.dolfinsis</groupId>
  <artifactId>dolfinhos-spring-boot-starter</artifactId>
  <version>0.6.0</version>
</dependency>
```

You also need a bean that says who the person is and three properties for the model. The Studio is at `/dolfinhos/studio`. The [Java guide](../java/README.md) has the full steps, including Spring Security.

## Moving from the `@dolfinhos/*` packages

Up to 0.6, each part was its own npm package. Now there is one. Uninstall every `@dolfinhos/*` package, install `dolfinhos` and change the imports. Don't mix the two in the same application.

| Before | Now |
| --- | --- |
| `@dolfinhos/core`, `server`, `connectors`, `providers`, `db-postgres` | `dolfinhos` |
| `@dolfinhos/nestjs` | `dolfinhos/nestjs` |
| `@dolfinhos/react`, `@dolfinhos/avatar`, `@dolfinhos/avatar/react` | `dolfinhos/react` |
| `@dolfinhos/studio` | `dolfinhos/studio` |
| `@dolfinhos/cli` | `npx dolfinhos` |
| `@dolfinhos/standalone` | [Docker image built from this repository](../packages/standalone/README.md) |

Keep `ai` in your project only if your application uses it directly. The `LanguageModel` type also comes from `dolfinhos`.

## Other stacks

Applications in other languages, and Node applications without NestJS, can use a separate server that reads an OpenAPI 3 document. It is more work: you run one more service and configure how it reads your login. It isn't our focus right now.

```bash
cp packages/standalone/docker-compose.example.yml packages/standalone/docker-compose.yml
cp packages/standalone/.env.example packages/standalone/.env   # APP_OPENAPI_URL, AUTH_*, model
cd packages/standalone && docker compose up -d
```

The [server's guide](../packages/standalone/README.md) covers the variables and the frontend.

If your Express or Fastify application has no OpenAPI document, it can generate one from its own routes:

```ts
import { expressRoutes, fastifyRoutes, isServiceRequest, openApiFromRoutes } from 'dolfinhos';

const adjustments = { 'POST /api/cards/:id/move': { summary: 'Move a deal', risk: 'high' }, 'DELETE /api/accounts/:id': { ignore: true } };

// Express 4 or 5, after registering your routes:
app.get('/dolfinhos/openapi.json', (req, res) => {
  if (!isServiceRequest(req.headers.authorization, process.env.APP_SERVICE_TOKEN)) return res.sendStatus(401);
  res.json(openApiFromRoutes(expressRoutes(app), { title: 'CRM', serverUrl: 'https://crm.example.com', routes: adjustments }));
});

// Fastify, before registering your routes (it uses schema.body, schema.querystring and schema.params):
const routes = fastifyRoutes(fastify);
```

Login, sign-up, webhook, health and Dolfinhos's own routes are left out (`DEFAULT_EXCLUDE`). So are wildcard paths, with a warning.

In Next.js (App Router), the routes are read from the files at build time. This writes `dolfinhos-openapi.json`, which you serve from a route protected by `isServiceRequest`:

```bash
npx dolfinhos openapi --next app --name CRM --server https://crm.example.com
```

Per-route adjustments go in `dolfinhos.routes.json`. The kind of each action comes from the HTTP verb. The `x-dolfinhos` field in the document (`kind`, `risk`, `ignore`, `rules`, `effects`, `examples`) changes it, including in OpenAPI documents you write by hand.
