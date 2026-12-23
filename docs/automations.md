# Automations, queue and channels

Work that starts with nobody in the panel: events, schedules, tasks and customer messages.

The examples use NestJS. In Python and Java, schedules and the task board come ready in the Studio, while application events and incoming messages aren't available yet.

## Events and automations

Your application declares the events it emits, and each company writes automations for them in plain language, in its settings:

```ts
events: { 'card.phase_entered': { description: 'A deal entered a phase.' } },
triggers: [{ id: 'welcome', event: 'card.created', instruction: (p) => `Welcome the deal ${p.title}.` }],

// Anywhere in the backend (doesn't wait; errors go to onError):
this.ai.emit('card.phase_entered', { tenantId, payload: { cardId, phase } });
```

```json
{ "rules": [], "automations": [{ "id": "proposal-24h", "event": "card.phase_entered", "instruction": "If the phase is Proposal, add a note: send within 24h." }] }
```

Each trigger and automation runs as a service actor, in its own session, under the same policies. Anything that needs approval goes to the inbox. The event's data reaches the model marked as information, not as instructions. `GET /dolfinhos/events` lists the events for the automations screen.

## Schedules and queue

With a queue, heavy work leaves the HTTP request. `emit` and `enqueueChat` only add to the queue, and a worker runs the jobs. It retries after 30 s, 1 min, 2 min and so on, up to 1 h, and an idempotency key discards the same webhook delivered twice. Delivery is at least once. The Postgres queue uses `for update skip locked`, so several instances share the work without Redis.

```ts
DolfinhosModule.forRoot({
  queue: createPostgresJobQueue({ client: pool }),
  // worker: false on instances that only serve HTTP, if a separate process handles the queue.
});

// An application event becomes a queued job; the same key delivered again is discarded.
await dolfinhos.enqueueChat({ tenantId, actor: botActor, channel: 'bot', pod: 'bot', message: 'Summarize ticket 123', sessionKey: 'ticket:123', key: 'ticket:123:summary' });
```

Each company sets up its own schedule in the Automations tab of the Studio, such as "weekdays at 8am, list the tickets with no activity for 48h", and picks the operator that does the work. It is a 5-field cron in the company's time zone (default `America/Sao_Paulo`, with daylight saving where it applies), at most every 5 minutes.

A scheduled task runs as the service actor `schedule:<id>` under the usual rules, and anything that needs approval goes to the inbox. The next run is queued before the current one starts. Runs missed while the system was down are skipped, and a scheduled task that failed isn't repeated, so nothing is done twice. Outside NestJS, call `dolfinhos.startWorker()`, or `dolfinhos.runJobs()` from a cron.

Mark a scheduled task as a report (`report: true`, or the option in the Studio) and each run is kept: the final text plus the tables and charts of the analysis queries. The Reports tab shows the last 30 of each task (`GET /dolfinhos/reports`, administrators only). To send them by email or WhatsApp, use the hook:

```ts
DolfinhosModule.forRoot({
  reports: createPostgresReportStore({ client: pool }),
  onReport: async (report, { moduleRef }) => moduleRef.get(MailService, { strict: false }).sendReport(report),
});
```

Your application's own jobs can use the same queue: `jobs: { sync_erp: async (job) => ... }` and `queue.enqueue({ type: 'sync_erp', ... })`.

## Task board and missions

The board is shared between operators and people. A mission is a task with a deadline and subtasks. An open task assigned to an operator is pending work: the worker picks it up and runs it as the service actor `board:<id>`, always in the same conversation, with the point where it stopped and the latest reports.

The operator finishes the task, hands it to a person (`esperando_pessoa`) or marks it to be looked at again in a few hours. If a run ends without updating the task, stops at an approval or fails, the task goes back to a person with the reason. The same happens after 20 runs without closing it.

```ts
const board = createPostgresTaskStore({ client: pool });
DolfinhosModule.forRoot({
  board,
  pod: ({ capabilities }) => createOrchestrator({ capabilities: [...capabilities, ...boardTools({ store: board })], ... }),
});
```

The tools are `quadro_ver` (view), `quadro_criar` (create) and `quadro_atualizar` (update). They only organize the work, and each action taken later still goes through the policy. Assigning a task to an operator makes it work on its own, so in a conversation only service actors can do it (`canAssignOperators` changes that). People assign tasks in the Studio. Don't give these tools to a customer bot.

In the Tasks tab of the Studio, whatever is waiting for a person comes first. Administrators can do everything. Others create tasks for people and work on their own. Changing the assignee or status uses the version you read, so it doesn't overwrite what the operator just did. The routes are `GET /dolfinhos/board` (`status=all`, `mine=1`, `parent=<id>`) and `POST /dolfinhos/board`.

## Messages from your application's channels

Dolfinhos doesn't talk to WhatsApp, email or any other channel itself. Your application does, through the provider it already uses (Meta, Evolution, Z-API, Twilio, SMTP and so on).

To send, your application's sending route or service becomes a capability like any other, of kind `send`, which asks for approval. To receive, your webhook checks the origin its own way and passes the message on:

```ts
createDolfinhos({
  ...,
  pods: { support: supportPod },
  queue,
  inbound: {
    pod: 'support',
    // The answer goes back through your application's channel, also after an approval in the inbox.
    reply: async ({ tenantId, channel, message, text }) => myWhatsapp.send(tenantId, message.from, text),
  },
});

// In the webhook you already have, after checking the provider's signature:
await dolfinhos.inbound.receive({ tenantId, channel: 'whatsapp', message: { id: msg.id, from: msg.phone, contactName: msg.name, text: msg.text } });
```

In NestJS, pass the same `inbound` to `DolfinhosModule.forRoot` and call `DolfinhosService.client.inbound.receive` in your webhook controller.

- **Use a support pod.** Each message becomes a conversation with `inbound.pod`, as the service actor `canal:<channel>`. Don't use the internal assistant, which reads the company's data. Give it a pod with only what a customer may see, such as the knowledge base with `audience: 'all'`.
- **The same person continues the same conversation,** except while a request is waiting for approval. For email, pass `conversation: 'message'` and each message keeps its own thread. The message's `meta` (subject, Message-ID) comes back whole in `reply`.
- **With `queue`,** the same `message.id` delivered again becomes a single job, and the webhook answers right away. Without a queue, the conversation runs right after, outside the request.
- **Only conversations opened by `inbound.receive` answer through `reply`.** A `meta` built in an ordinary conversation sends nothing.
