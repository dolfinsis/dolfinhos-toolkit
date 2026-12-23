# Knowledge and memory

There are three different things here: company documents, facts about people and the way the team works.

Some built-in tool names are in Portuguese. They appear here exactly as they are in the code.

## Knowledge base

Company documents (FAQs, policies, explanations) that agents look up with a tool. Each document is `internal` (only the team's assistant) or `all` (the customer bot too). In Postgres, the search uses Portuguese full-text search on text without accents, with no extension or embeddings key.

```ts
knowledgeTool({ store: knowledge, audience: 'internal' }) // panel
knowledgeTool({ store: knowledge, audience: 'all' })      // customer bot: internal documents never reach it
```

## Long-term memory

Short facts about someone, saved by a tool and read into the prompt of later conversations, fenced off as data. Your application decides who each conversation can save facts about:

```ts
const subjects: FactSubjects<Ctx> = ({ ctx }) => ({ me: { type: 'user', id: ctx.userId } });
rememberTool({ store: facts, subjects });
systemPrompt: ({ ctx, screen }) => memoryPrompt({ store: facts, ctx, screen, subjects }),
```

Keep the two sides separate. What the team notes about a customer goes in its own type, which the support bot never reads. What the bot saved from the customer's words reaches the panel through `unverified`, in a separate block marked as an unverified report, with no way to save there:

```ts
memoryPrompt({ store: facts, ctx, screen, subjects, unverified: customerReports })
```

In the panel, ask for approval before saving. That is the default for `createOrchestrator` and `createPod`, because the `lembrar` (remember) tool is a `create`. The prompt can contain customer reports, so this way a person sees each save. `defineDolfinhos` allows it without approval unless you pass your own `policies`. If the memory option depends on the screen (the open contact), put the id in its name (`contact:<id>`). An approval given after switching screens then fails instead of saving in the wrong place.

In a bot, only remember the customer when the channel proves who they are, as WhatsApp and email do. In a website chat, anyone can type someone else's email. People can see and delete their own facts (`GET/DELETE /dolfinhos/facts`), and administrators see all of them. The 50 most recent facts per person are kept.

## Process memory

What the team wants operators to follow, beyond facts about people. There are four types, and each one can apply to the whole company, an operator, a person or a customer:

| Type | Example | Who saves it | How it changes behavior |
|---|---|---|---|
| Procedure | "Refund: check the invoice → open a ticket → tell finance" | The operator suggests it after a task with several steps, and a person approves | Looked up with `consultar_memoria` before planning, and becomes a suggested plan |
| Restriction | "Never send payment slips over WhatsApp" | A person, or the operator suggests it after a refusal | Goes into every operator's instructions and, with blocking on, becomes an enforced `deny` rule |
| Preference | "Bia wants summaries in bullet points" | A person, or that same person through the assistant (applies at once) | Goes into the instructions |
| Episode | "Request: mark 9 as delivered. Done: Update order" | Saved automatically at the end of each run that changed something | Looked up with `consultar_memoria` when the subject comes back |

```ts
const memoryItems = createPostgresMemoryItemStore({ client: pool });
const scopes: MemoryScopes<Ctx> = ({ ctx }) => ({ you: { type: 'user', id: ctx.userId } });

createOrchestrator({
  capabilities: [...capabilities, ...processMemoryTools({ store: memoryItems, scopes })],
  // Being in the shared instructions, it also reaches each operator that is called.
  instructions: async ({ ctx, screen }) => 'You help...' + (await processMemoryPrompt({ store: memoryItems, ctx, screen, scopes })),
  operators: { store: operators, memory: memoryItems }, // each operator's memory goes only to it
});

DolfinhosModule.forRoot({ memoryItems, episodes: true /* or ({ meta }) => ({ scope: { type: 'contact', id: ... } }) */ });
```

What an operator suggests waits for review in the Memory tab of the Studio, up to 30 per company. Administrators approve, edit or reject it there, set an expiry and choose which action a restriction blocks. A memory that is almost the same as another of the same type and scope updates it instead of creating a duplicate, and a suggestion never downgrades something already approved. Episodes are summaries built from the request, the actions taken and the answer, without calling the model again. The 100 most recent per scope are kept. The customer bot only sees what is marked for it (`audience: 'all'`).

The Postgres search uses Portuguese full-text search. To search by meaning as well, pass `embeddings: { dimensions, embed }`: the table gets a `pgvector` column and the search adds the two scores. Without it, you need no extension.
