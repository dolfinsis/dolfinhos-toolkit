# Agents and operators

How the assistant is built, when it passes work on and how to serve customers.

Some built-in tool names and ids are in Portuguese. They appear here exactly as they are in the code.

## One agent, or an orchestrator

`defineDolfinhos` and the Python and Java packages build **a single assistant** that reads and changes data directly, with every action available. It makes fewer model calls per request, and policies, approvals and plans work the same. Work only goes to another agent in two cases:

- there is an active [operator](#operators-each-companys-ai-team) for that area;
- the catalog has more than 40 actions, counting reads and internal ones such as memory and the task board. With too many tools the model picks the wrong one, so the assistant starts to delegate.

To always delegate, use `defineDolfinhos({ delegation: 'always' })`. `createOrchestrator` is the other way around: it delegates by default, and `delegation: 'auto'` turns on the behavior above.

## Orchestrator: agents on demand

When it delegates, the orchestrator still talks and reads directly. To change something, it:

1. **Finds the right actions** with `buscar_capacidades`, among all those the policy lets that user use.
2. **Proposes a plan** with `propor_plano` when the request has two or more changes. The user approves the whole plan at once.
3. **Creates a specialist** with `delegar_tarefa`. This is a new agent with only the actions the task needs and the reads of the same area. It does the work and returns a summary with `concluir_tarefa`.

```ts
pod: ({ capabilities }) =>
  createOrchestrator({
    name: 'Assistant',
    capabilities,
    model: fastModel, // orchestrator
    workerModel: strongModel, // specialists
    planCovers: ['create', 'update', 'action'], // default
    instructions: ({ ctx }) => `You are helping ${ctx.actor.name}.`,
  }),
```

An approved plan follows these rules:

- **What it allows:** only the actions it listed, the number of times it listed ("rename 3 phases" allows 3 updates), and only until that request ends. A new message ends the plan.
- **What it doesn't allow:**
  - deletions and messages to customers, which still ask one by one unless the application adds those kinds to `planCovers`;
  - high-risk actions, unless you set `planCoversHighRisk`;
  - floors (`requiresApproval`);
  - rules that ask depending on the data of the call, such as a value above a limit;
  - anything the policy denies.
- **What the card says:** the plan allows each action on any record, up to the number of times listed.
- **Audit:** each action run under a plan is recorded with the plan's id (`plano:<id>`).
- **Session:** the specialists it creates are saved in the session. An approval in the middle of a specialist's work resumes with that specialist, while a new message goes back to the orchestrator.
- **Limits:** one specialist at a time, and at most `maxWorkers` (default 5) per request.

## Operators: each company's AI team

An orchestrator's specialist exists only during one request. An **operator** is saved. It has a name, a face, a role, a way of working and things it must never do. Each company starts with one, the **chief operator**, which is the orchestrator itself. After that:

- **The chief calls** the team's operators with `acionar_operador`, and only creates a temporary specialist when nobody covers the work.
- **The chief suggests** a new operator with `propor_operador` when a kind of work keeps coming up. The suggestion stays inactive until an administrator reviews and activates it in the Studio.
- **Administrators create, edit, pause and archive** operators in the Operators tab of the Studio.

```ts
const operators = createPostgresOperatorStore({ client: pool }); // or createInMemoryOperatorStore()

DolfinhosModule.forRoot({
  // ...
  operators,
  pod: ({ capabilities }) => createOrchestrator({ name: 'Assistant', capabilities, model, operators: { store: operators } }),
});
```

- **An operator's actions come by area.** You choose tags and entities (`{ tags: ['tickets'], kinds: ['read', 'update'] }`), not names, so a new route with the same tag is included automatically.
- **It never has more than whoever asked.** When called, an operator gets only the actions of its area that the policy allows in that context, and each action still goes through the policy and the approvals. An operator can never create another active one.
- **The chief is always active,** and the id `chefe` is reserved.
- **Limits per operator** (in the Studio): actions per call (changes, not reads), model calls per minute, and cost over the last 24 hours. The last two are checked when the operator is called and need usage data: `operators: { store: operators, usage }`, with the same `usage` as the module. Usage is recorded when each run ends, so this slows an operator down but isn't an exact ceiling. The company's monthly limit still applies on top.
- **Routes:** `GET /dolfinhos/operators` (administrators see all of them; others see only the active ones, to show the name and face) and `POST /dolfinhos/operators` (creates without `version`, edits with the `version` you read, and answers `409` if someone else saved first).
- **In the panel:** the `agent.active` event carries `operatorId`. Use `<OperatorHead>` from `dolfinhos/react` with `expressionFor(event.type)` to make the face react: thinking, talking, using a tool, waiting for approval, happy when done, or error.

## Each operator's performance

In the Operators tab, the Performance panel shows what each operator did in the last 7 or 30 days: actions, approval rate (approved out of those that asked someone), actions blocked by a rule or limit, errors, tasks finished on the board, average time to finish and cost. The numbers come from the audit log, the usage per operator and the task board. The route is `GET /dolfinhos/operators/stats?from&to`, for administrators. On the server, use `dolfinhos.operators.stats({ tenantId, from, to })`. Reads only count with `auditReads`.

## Fixed agents

If you prefer a fixed team, build the agents from the catalog with selectors, without listing tools one by one:

```ts
pod: ({ capabilities }) =>
  createPod({
    name: 'Assistant',
    entryAgentId: 'assistant',
    capabilities,
    agents: [
      { id: 'assistant', name: 'Assistant', model, systemPrompt: '...', capabilities: { kinds: ['read'] }, handoffs: ['pipeline'] },
      { id: 'pipeline', name: 'Pipeline', model, systemPrompt: '...', capabilities: [{ kinds: ['read'] }, { tags: ['pipes', 'cards'] }] },
    ],
  }),
```

## Customer bots

A support bot is another pod. Its tools only see the open conversation, and it runs as a service actor (a technical user of your application, with its own permissions):

```ts
DolfinhosModule.forRoot({
  // ...
  pods: (args) => ({ bot: createBotPod(args) }),
  // Context of the service actor, with the credentials it uses to call the API.
  serviceContext: ({ tenantId, channel, meta, moduleRef }) => assistant.context(tenantId, channel, meta),
  // After someone approves one of the bot's requests, its answer goes to the customer.
  onRunFinished: ({ source, pod, meta, result }) => { if (source === 'inbox' && pod === 'bot') deliver(meta, result.text) },
})

// When each customer message arrives:
const result = await this.ai.client.chat({
  ctx,                                   // service actor, 'bot' channel
  pod: 'bot',
  sessionKey: `bot:${conversation}:${messageId}`, // created if it doesn't exist
  history,                               // the conversation your application already stores (text only)
  message,
  meta: { conversationId, contact },     // shown in the approvals inbox
});
```

An agent's model, temperature and prompt can be functions of the context (`model: ({ ctx }) => ...`), so each product can have its own.
