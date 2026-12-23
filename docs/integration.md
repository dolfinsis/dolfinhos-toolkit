# Backend, screens and MCP

How to use Dolfinhos in your backend code, in your application's screens and from other AI clients.

## Call it from your backend

```ts
constructor(private readonly ai: DolfinhosService) {}

const result = await this.ai.client.task({ ctx, instruction: 'Summarize the deals with no activity for 7 days' });
// result: { status, text, pendingApproval, sessionId, events }

await this.ai.client.chat({ ctx, sessionId, message: 'and the contact?' });
await this.ai.client.approve({ ctx, sessionId, executionId, approved: true });
```

Outside NestJS, `createDolfinhos({ pod, memory, policies, settings, audit })` gives you the same client, and `toFetchHandler`/`toNodeHandler` serve the panel in Next.js, Hono, Express or Fastify.

## Studio

The Studio is served at `/dolfinhos/studio`, with the chat, the approvals and the administration. In NestJS, change the path with `studio: { path: 'ai' }` or turn it off with `studio: false`. To put the screens in your own frontend:

```tsx
import { DolfinhosStudio, StudioProvider } from 'dolfinhos/studio';
import 'dolfinhos/studio/styles.css';

<StudioProvider endpoint="/dolfinhos" headers={() => ({ authorization: `Bearer ${token()}` })} navigate={navigate}>
  <DolfinhosStudio section={tab} onSectionChange={setTab} currency="USD" />
</StudioProvider>
```

The look comes from CSS variables (`--dlf-font`, `--dlf-primary`, `--dlf-radius` and others) that you override in `.dlf`. Each screen is also exported on its own.

The screens are in English or Portuguese, following the browser language. To choose it yourself, pass `locale="en-US"` or `locale="pt-BR"` to `StudioProvider`; dates and numbers use it too.

## Assistant on your screens

`DolfinhosAssistant` puts the assistant in your React application, whether the backend is NestJS, FastAPI or Spring Boot. A dolphin lives in the request field. When it works, it flies to the record on the screen, shows what it is doing and asks for approval right there.

```tsx
import { DolfinhosAssistant, DolfinhosProvider } from 'dolfinhos/react';
import 'dolfinhos/react/styles.css';

<DolfinhosProvider endpoint="/dolfinhos" headers={() => ({ authorization: `Bearer ${token()}` })}>
  <App />
  <DolfinhosAssistant onDataChange={() => queryClient.invalidateQueries()} />
</DolfinhosProvider>
```

`onDataChange` runs after an action changes something, so your screen can load the new data. The dolphin only shows the work: your API makes the change, with the person's login and your rules.

You choose where the field goes with `placement`:

| `placement` | Where it appears |
| --- | --- |
| `button` (default) | A round button in the bottom right corner, which opens the field |
| `bottom` | Floating at the bottom, in the center |
| `top` | Where you put the component, and it stays visible as the page scrolls |
| `sidebar` | Where you put the component, in a narrow layout for a side menu |

With `top` and `sidebar`, render the component inside your page or menu, still under `DolfinhosProvider`. If your menu closes on small screens, switch to `button` there: a hidden field also hides the approval request.

### Mark what the dolphin can visit

```tsx
<section data-dolfinhos="stage:won">
  <Card data-dolfinhos={`deals:${deal.id}`} />
</section>
```

- **A record** is the resource in the route and its id. `POST /deals/:id/move` with id 4 goes to `deals:4`. In NestJS, `@AiCapability({ entity: 'deal' })` changes the name to `deal:4`.
- **A list** is only the resource, like `deals`.
- **A destination** is a field and its value. When an action sends `stage: "won"` and `stage:won` is on the screen, the dolphin carries the card there.

The attribute has to reach the HTML element, so your `Card` must pass it on. Nothing breaks when a record isn't marked or isn't on the screen: the conversation works the same and the approval opens next to the field.

When the assistant works with a team, each operator is a dolphin with its name and color. Saved operators fly in from outside the screen, and specialists created for the task come out of the main dolphin. They work one at a time.

Other options: `suggestions` lists ready-made requests, shown when the person enters the field, and `locale` sets the language (`en-US` or `pt-BR`; the default follows the browser). The colors come from the same `--dlf-*` variables as the Studio, and `--dlf-z` sets the stacking order (1000 by default). People who ask their system for less motion get no flights.

## React panel

To build the whole chat yourself, use the hook:

```tsx
<DolfinhosProvider endpoint="/dolfinhos" headers={() => ({ authorization: `Bearer ${token()}` })} context={{ cardId }}>
  <AgentPanel />
</DolfinhosProvider>
```

`AgentPanel` is a component you write. In it, `useDolfinhos()` returns the messages, the active agent and the pending approval, with a readable sentence for each action. It also returns the functions `sendMessage`, `approveAction`, `rejectAction`, `stop` and `reset`.

Tables and charts an operator displayed arrive in `message.tools[i].artifact`. `<ArtifactView artifact={tool.artifact} />` draws them in SVG, with no dependencies and the data in a table below. The series colors come from `--dlf-series-1` to `--dlf-series-4`.

## SSE events

| Event | Payload |
| --- | --- |
| `run.started` | `{ sessionId, runId }` |
| `agent.active` | `{ agentId, agentName, fromAgentId?, reason? }` |
| `text.delta` | `{ agentId, chunk }` |
| `tool.calling` | `{ agentId, toolCallId, toolName, title?, args, kind?, target? }` |
| `tool.approval_required` | `{ agentId, executionId, toolCallId, toolName, title?, args, description, summary?, kind?, target? }` |
| `tool.result` | `{ agentId, toolCallId, toolName, title?, status: success \| error \| rejected, output, artifact? }` |
| `run.completed` | `{ status: completed \| awaiting_approval, usage, durationMs }` |
| `run.error` | `{ code, message }` |

`kind` says whether the action reads, creates, updates and so on, and `target` is the record it touches, like `deals:4`. The assistant's internal steps have no `kind`.

## MCP server (Claude, Gemini, Cursor and others)

In NestJS and other Node backends, Dolfinhos can also expose your application as an **MCP server** (Streamable HTTP at `POST /dolfinhos/mcp`). It follows the same capabilities, permissions, company rules, preferences, knowledge base and audit. You don't need a `pod` or an LLM key on the server, because the connected client (Claude, Gemini or Cursor) runs the model.

```ts
DolfinhosModule.forRoot({
  context: (req) => userFromRequest(req),
  settings, audit, knowledge,
  // Optional: use it along with `pod`, or `mcp` alone (no LLM in the backend).
  mcp: {
    name: 'construction',
    readOnly: true, // shortcut to allow reads only (data analysis)
    instructions: 'Money values are in cents. Always give the project and the period.',
    mode: 'direct', // or 'catalog' (search + run, for APIs with many routes)
    resources: true, // exposes `knowledge` as MCP Resources (dolfinhos://knowledge/<id>)
    auditReads: true, // records everything the MCP client read in the Studio's audit log
    prompts: [
      {
        name: 'project_deviation',
        description: "Analyzes a project's schedule and budget deviations",
        args: { projectId: { description: 'Project ID', required: true } },
        render: ({ projectId }) => `Check the budget and measurements of project ${projectId} and point out deviations.`,
      },
    ],
  },
  policies: [
    // Rules just for the MCP channel (each company can also edit its own in the Studio)
    { match: { channel: 'mcp', kind: 'delete' }, mode: 'deny', final: true },
  ],
})
```

MCP follows the policies this way:

- **`mcp` channel:** every MCP call carries `channel: 'mcp'`, so your application's rules and each company's rules apply to it.
- **Closed by default:** actions in `deny` or `ask` mode don't run through MCP. Reads are free, and changes only go through when a rule sets `mode: 'auto'` for `channel: 'mcp'`. That rule can be the application's or the company's, within `tenantOverridable` and `final`. With `readOnly: true`, only reads are visible or can run.
- **Company preferences:** `settings.instructions`, edited in the Studio, are added to `mcp.instructions` and sent in the `initialize` handshake.
- **Outside NestJS:** use `createMcpServer(...)`, or `createDolfinhos({ ..., mcp })`, with `toFetchMcpHandler` or `toNodeMcpHandler`.

To connect from Claude Code, Gemini CLI, Cursor or another MCP client:

```json
{
  "mcpServers": {
    "construction": {
      "url": "https://api.example.com/dolfinhos/mcp",
      "headers": {
        "Authorization": "Bearer <user token>"
      }
    }
  }
}
```
