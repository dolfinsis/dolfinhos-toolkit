# Production

What to check before you deploy, and how to follow costs, keys and multiple instances afterwards.

The option names here are the NestJS ones. The [Python](../python/README.md) and [Java](../java/README.md) guides list theirs.

## Before you deploy

**Data**

- Pass `stores: postgresStores(pool)`. Without it, conversations, rules and audit disappear on restart. The tables are created on startup in the `dolfinhos` schema, so include that schema in your backups.
- With a `pg.Pool`, live notices already work across instances.

**Who can do what**

- Check `adminRoles` (or `canManage`). Whoever passes there changes rules and sees the audit log.
- Every authenticated route becomes an action. Hide what the AI shouldn't see with `@AiIgnore()`, or use `include` to work from an allowlist.
- Write the rules no company may loosen with `final: true`.
- Passing `policies` to `defineDolfinhos` replaces its default rule, which lets the `lembrar` (remember) action run without approval. To keep that, add `{ match: { capability: 'lembrar' }, mode: 'auto' }` to your list.
- Test with two companies. Dolfinhos calls your API as the person, so your application is what keeps one company's data apart from another's.

**Repeated actions**

- Store the `Idempotency-Key` in routes that create or send something, and return the earlier response when the key comes back. The [example CRM](../examples/crm/src/idempotencia.ts) shows how.
- An approval request lasts 7 days. To change that, pass `approvalTtlMs` to `createOrchestrator` or `createPod`.

**Costs**

- Pass `pricing` with a `fallback`. Without prices there is no cost, and the monthly limit doesn't work.

**Address**

- Internal calls go to `http://127.0.0.1:${PORT}`. If your application listens somewhere else, pass `apiUrl`. With `setGlobalPrefix`, pass `globalPrefix`.

**In CI**

- `dolfinhos generate --check` fails if the capabilities file is out of date.
- `dolfinhos rules check` fails if an action started to run on its own, to ask or to be forbidden for some role. See [how to pin the rules](security.md#pin-the-rules-in-tests-dolfinhos-rules).
- `dolfinhos eval run` replays recorded conversations and fails if a rule or an action behaves differently.

## Usage and costs

Each run records tokens per model, including those read from the cache. With a price table, that becomes a cost, and each company can have a monthly limit. When it is reached, runs stop before calling the model, without using up pending approvals.

```ts
usage: createPostgresUsageStore({ client: pool }),
pricing: { currency: 'USD', models: { 'deepseek-flash': { input: 0.14, cachedInput: 0.0028, output: 0.28 } } },
```

The prices above are only an example. Use your provider's current ones.

`GET /dolfinhos/usage?from&to` returns the total, by day, by channel and by model. The limit lives in the company's settings (`budget: { monthly }`).

Add a `fallback` to the table, with the price of the most expensive model you use. A model that isn't listed then counts toward the cost and the limit. The first use of a model with no price at all goes to `onError`. The limit is checked before each run, so runs that start together all go through, and the ceiling is approximate.

## Providers and models per company

Each company chooses its provider (DeepSeek, Claude, ChatGPT and so on) and a model for each role in the application, from the list its key can see. On every request, the router decides which model and key to use: the company's choice, the key it saved with the suggested models, or the platform's account.

```ts
const models = createModelRouter({
  providers: { deepseek: deepseekProvider(), anthropic: anthropicProvider({ defaults: { assistant: 'claude-opus-5-5' } }), openai: openaiProvider() },
  roles: { assistant: { label: 'Assistant' } },
  credentials, settings,
  platform: { provider: 'deepseek', apiKey: process.env.DEEPSEEK_API_KEY },
});

createOrchestrator({ ..., model: ({ ctx }) => models.model(ctx.tenantId, 'assistant') });
createDolfinhos({ ..., models, credentials: { store: credentials } });
```

The routes are `GET /dolfinhos/models`, `GET /dolfinhos/models/:provider/available`, `PUT /dolfinhos/models` and `DELETE /dolfinhos/models` (back to automatic), for administrators only. The providers for keys then come from the router, each with its own key test. A company with no key and no platform account gets a `MissingModelError` that says what to do.

## API key per company

Each company can save its own AI provider key and pay for its own usage. The key is tested before it is saved, encrypted (AES-256-GCM, tied to the company and the provider) and never sent back to the browser. The screens only see how it ends.

```ts
credentials: {
  store: createPostgresCredentialStore({ client: pool, encryptionKey: process.env.DOLFINHOS_ENCRYPTION_KEY }),
  providers: { deepseek: { label: 'DeepSeek', validate: testKey } },
},

// The model uses the key of whoever is asking:
model: async ({ ctx }) => createDeepSeek({ apiKey: await companyKey(ctx.tenantId) })('deepseek-flash'),
```

Keep the `encryptionKey` secret in the environment, never in the database. Changing it invalidates the saved keys. The routes are `GET /dolfinhos/credentials`, `PUT /dolfinhos/credentials/:name` and `DELETE /dolfinhos/credentials/:name`, for administrators only. On the server, `client.credentials.get(tenantId, name)` returns the key for use.

## Live notices across instances

`GET /dolfinhos/stream` is an SSE stream with short notices for the company, from any instance: `approvals.changed` and `board.changed` (with the task's id). The notices carry no content. The screen fetches the rest through the usual routes, with the usual permissions. The Studio uses this to refresh the approvals inbox and the board on its own, and reloads everything when it reconnects.

With a single instance, the in-memory default is enough. With several, use Postgres `LISTEN/NOTIFY`, without Redis:

```ts
DolfinhosModule.forRoot({ bus: createPostgresEventBus({ client: pool }) });
```

Each process with someone listening holds one connection from the pool and reconnects on its own if it drops. Outside NestJS, `dolfinhos.watch(tenantId)` returns the stream for `sendNodeResponse` or `toResponse`.

## OpenTelemetry

Pass your application's tracer and each run becomes an `invoke_agent <pod>` span (company, session, source, channel, status and tokens), with an `execute_tool <tool>` span per call (operator, policy decision and status). The tool's span is active while it runs, so what your application already measures, such as database and HTTP calls, shows up inside it. Inputs and outputs don't go into the trace.

```ts
import { trace } from '@opentelemetry/api';
DolfinhosModule.forRoot({ tracer: trace.getTracer('dolfinhos'), ... });
```

Dolfinhos doesn't depend on `@opentelemetry/api`. Without a tracer, nothing is measured.

## Evaluations (`dolfinhos eval`)

A real conversation becomes a regression test. `eval record` saves what the AI answered, the result of each action and what happened to it: whether it ran, asked for approval or was blocked. `eval run` replays the cases on the application as it is now, with the recorded answers. The AI isn't called and no action really runs, except internal ones such as calling an operator. What changes is your application: a rule that now blocks, a renamed parameter, an action that is gone or an operator without permission shows up as a difference.

```bash
npx dolfinhos eval record --url http://localhost:3000/dolfinhos --token <admin> --session <id> --name "cancel paid order"
```

```bash
npx dolfinhos eval run --url http://localhost:3000/dolfinhos --token <admin>   # reads evals/*.json; exits with 1 if anything changed
```

- **Routes:** `POST /dolfinhos/evals/record` and `POST /dolfinhos/evals/run`, for administrators. The replay uses the rules of the caller's company.
- **On the server:** `dolfinhos.evals.record({ sessionId, name, ctx })` and `dolfinhos.evals.run({ evalCase, ctx })`. `recordEval` and `runEval` work without a server, directly in a test.
- **Review before you commit.** The outputs of the actions stay in the file, with keys removed and long texts cut, and they may contain customer data.
- **Large cases** can exceed NestJS's body limit (100 KB by default). Raise it with `app.useBodyParser('json', { limit: '2mb' })`.
