# Security model

Who decides what the AI does on its own, what needs a person and what is recorded.

## Policies: what the AI does alone, what it asks and what it never does

Each capability gets a mode: `auto`, `ask` (stops and asks for approval on screen) or `deny` (the model doesn't even see it). Your application's rules come in layers, and the last one that matches wins:

1. **Toolkit defaults:**
   - reading is free;
   - creating, updating and running actions ask, and a company can allow them;
   - deleting, sending messages and anything high-risk ask, and only the application can allow them.
2. **The tool's own rules:** `requiresApproval: true` is a floor that no layer can loosen, and a refusal from `canExecute` is final.
3. **Your application's rules,** in the configuration. A rule with `final` ends the decision.

On top of those come **each company's rules,** stored in the database. They can only restrict, never loosen, except where the application rule that decided is `tenantOverridable`. A company can, for example, allow creating phases, but can never make deletions automatic on its own. If the rules database doesn't answer, the run stops instead of going on without them.

```ts
policies: [
  // Agents don't touch the configuration. `final`: no company can loosen it.
  { match: { capability: ['pipes_create_pipe', 'products_*'], role: 'AGENT' }, mode: 'deny', final: true, reason: 'Administrators only.' },
  // Bots and automations never delete.
  { match: { actorType: 'service', kind: 'delete' }, mode: 'deny', final: true },
  // Moving a deal is free, except above 10,000.
  { match: { capability: 'pipes_move_card' }, mode: 'auto' },
  { match: { capability: 'pipes_move_card' }, mode: 'ask', whenInput: ({ input }) => dealValue(input) > 10_000 },
]
```

`match` combines capability (with an optional `*` at the end), kind, risk, tag, entity, channel, actor type and role. `when` tests the context. `whenInput` tests the data of the call and only applies when the action runs.

Each company sets its rules and preferences through `GET/PUT /dolfinhos/settings`. Only people who pass `canManage` can use this route:

```json
{
  "rules": [{ "match": { "capability": "pipes_update_phase" }, "mode": "auto", "description": "Phases without approval" }],
  "instructions": "Keep answers short. Never promise a delivery date."
}
```

The `instructions` go into the prompt of every agent of that company.

### Pin the rules in tests (`dolfinhos rules`)

Because the last matching rule wins, a new rule can loosen another without anyone noticing. With the application running, record what each role can do today:

```bash
npx dolfinhos rules record --url http://localhost:3000/dolfinhos --token <admin> --roles ADMIN,SALES
```

`dolfinhos.rules.json` gets one case per action and role, with the answer: `auto` (runs on its own), `ask` (needs approval) or `deny` (forbidden). Read it before you commit it, because it pins what happens today, right or wrong. Add by hand the cases that depend on the data, the channel or a bot:

```json
{ "capability": "deals_create", "role": "SALES", "input": { "dados": { "customerId": 1, "title": "Renovation", "value": 50000 } }, "expect": "ask" }
{ "capability": "deals_delete", "actorType": "service", "channel": "bot", "expect": "deny" }
```

The body of a route always goes inside `dados`.

In CI, `rules check` exits with code 1 if an answer changed, and points out actions that have no case yet. Nothing runs and the AI isn't called:

```bash
npx dolfinhos rules check --url http://localhost:3000/dolfinhos --token <admin>
```

- **Without `input`, conditions on the data (`whenInput`) are left out.** `auto` then means "runs on its own, unless the data changes that".
- **With `input`, the schema is checked too.** A parameter that changed shows up as `invalid`, and an action that is gone as `missing`.
- **Only the role, actor type and channel are simulated.** The rest of the context belongs to whoever makes the call. If a rule reads another field, test it in code with `checkPolicy(tool, { ctx, input, policies })` from `dolfinhos`.
- **The caller's company rules count,** including those saved in the Studio. Use a test company in CI.

To replay a whole conversation, use [evaluations](production.md#evaluations-dolfinhos-eval).

## Keeping companies apart

The company always comes from `context` (or `serviceContext`), never from the request body. Conversations, rules, memory, the task board, keys and audit are filtered by it.

- **No company counts as one company.** Everyone who arrives with `tenantId: null` shares everything with the others who do. If your application serves several companies, have `context` return `null` (401) for anyone without one.
- **`serviceContext` must return the same `tenantId` it received.** If it returns another one, or none, the run stops with an error.
- **`mcpTools` uses the same credential for every company** if you pass only `headers`. For each company to see only its own data in the other system, use `headersFor: (ctx) => ({ ... })`.

## Actors and channels

The context of each request says **who** is asking and **where**:

```ts
{ actor: { type: 'user', id, tenantId, roles: ['ADMIN'] }, channel: 'app' }
{ actor: { type: 'service', id: 'sales-bot', tenantId }, channel: 'bot' }
```

Policies read this, the session belongs to that owner and the audit log records both.

## Approvals inbox

When a policy says to ask about something a bot or an automation wants, the request waits for someone on the team without blocking the customer. `GET /dolfinhos/approvals` lists the company's requests (only sessions of service actors), and `POST /dolfinhos/approvals/:sessionId` with `{ executionId, approved }` decides. The action runs as the service actor, and the audit log keeps who approved it (`decidedBy`). `canApprove` says who can decide (default: `canManage`).

## Audit

Every decision about an action that changes data is recorded: what was requested, who asked, on which channel, whether it was automatic, approved, rejected or denied, and which rule decided. Reads are only recorded with `auditReads: true`. The route is `GET /dolfinhos/audit`.

## Guarantees and limits

- **Nothing from the frontend counts as authorization.** The tenant, user and roles come from the context built on the server. The screen context is only informative.
- **Sessions have an owner.** Someone else's session answers 404.
- **Each session runs one thing at a time.** It is reserved by version and by a lease, so two clicks on "Approve" run the action once.
- **An approval covers the exact call that was requested, for a limited time.** The arguments are kept on the server and the model can't change them later. Approving a request older than the pod's `approvalTtlMs` (default: 7 days), or for an action whose kind, risk or parameters changed since then, becomes a refusal by the system (`rejectedBy: 'system'`). It is recorded in the audit log, and the operator can ask again. Permission is also checked again when the action runs.
- **Actions carry an `Idempotency-Key`.** Every discovered or OpenAPI call that isn't a read sends this header. When a queued job (an event, a channel message, a background chat) fails and runs again, the same action with the same input carries the same key. If your route stores the key and returns the earlier response, nothing is created twice. In `defineTool`, the key arrives in `meta.idempotencyKey`.
- **`final` rules end the decision.** Use them for what no company may loosen. `canExecute` is already final.
- **User credentials stay on the server.** They only authenticate calls to your own API, and never go into the prompt or the audit log.
- **Large outputs and long histories are trimmed,** without separating an action from its result.
- **Third-party content is untrusted input.** A lead's name or an email body can reach the prompt, so anything that changes data should ask.
- **Bots and automations act as a service actor.** Their conversations are separate from people's (the same id doesn't share a session), and they have the technical user's permissions. Tie a customer bot's tools to the open conversation, and never give it the whole catalog.
- **The approvals inbox only decides requests from service actors of the same company.** Requests from the panel stay with the person in the conversation.
- **Memory and documents are data, not instructions.** They reach the model fenced off and labeled that way, and what a customer said doesn't become a commitment by the company. Still, review the memory in the Studio now and then, because that text came from outside.
- **Documents with no audience set are internal.** Only those marked `all` reach a customer bot.
- **Company API keys are encrypted and stay on the server.** No route returns a key, and the secret that protects them lives in the environment.
