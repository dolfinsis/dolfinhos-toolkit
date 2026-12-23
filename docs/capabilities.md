# Capabilities

What the AI can do in your application, where that comes from and how to adjust it.

## What a capability is

A capability is one thing your application can do, such as `pipes_create_pipe` or `contacts_list`. Each one has:

- **a kind:** `read`, `create`, `update`, `delete`, `action` or `send` (talks to someone outside);
- **a risk:** `low`, `medium` or `high`;
- **tags and an entity;**
- **business context (optional):** `rules` (rules and preconditions), `effects` (what changes beyond the obvious) and `examples` (typical requests).

Discovered capabilities call your application's own API with the user's token. The same permissions, validation and error messages apply as on your screens.

- **Paths are checked.** `.` and `..` parameters are refused, and the final path is compared with the route's, so a call never lands on another route.
- **Precedence:** the generated file comes last, the decorator in the code beats it, and `overrides` in the configuration beat both.
- **The kind follows the HTTP verb.** A route that isn't GET never becomes a read, and DELETE is always a deletion.
- **The capabilities file must be valid.** If it is broken, or the path you gave doesn't exist, the application doesn't start. Losing the `ignore` entries would expose actions your team hid.
- **Every authenticated route becomes a capability by default.** Use `include` to work from an allowlist, and `uriVersioning` if your API is versioned by URI.
- **`dolfinhos generate` only works outside production** by default (`canDescribe`).
- **Descriptions need a review.** What the AI writes goes into the file with `"reviewed": false`. Check the title, description, kind and risk, then delete that line. Until you do, `dolfinhos doctor`, `generate --check` and the Operators tab in the Studio remind you. The reminder blocks nothing: the action works and the rules apply as usual.
- **Changes between starts are reported.** With `catalog: createPostgresCatalogStore({ client: pool })`, each start compares the capabilities with the previous one. Anything added, removed or changed in kind, risk or parameters goes to the log and to a notice in the Operators tab (`GET /dolfinhos/capabilities/changes`). Operators left without actions, or whose named actions are gone, are flagged.
- **In CI,** `dolfinhos generate --check` exits with code 1 if the file is out of date (an action with no description, or an entry for an action that no longer exists). It doesn't call the AI.

To adjust a route, use the decorator or the generated file:

```ts
@AiCapability({ title: 'Move a deal', risk: 'high' })
@Post('cards/:id/move')
moveCard() {}

@AiIgnore() // the AI never sees it
@Post('auth/login')
login() {}
```

Business context is what the route doesn't show. The model and MCP clients read it along with the description:

```ts
@AiCapability({
  title: 'Cancel an order',
  rules: ['Only orders that have not been invoiced.', 'Customer with overdue payments: tell finance first.'],
  effects: ['Returns the items to stock.', 'Emails the cancellation to the customer.'],
  examples: ['cancel order 1234', "the customer gave up on yesterday's purchase"],
})
@Post('orders/:id/cancel')
cancel() {}
```

You can write the same fields in the capabilities file, in the discovery `routes` and in the `x-dolfinhos` field of an OpenAPI document. Each list takes up to 10 items of 300 characters. Writing a rule here doesn't enforce it: your application does that, in the route's validation. The text keeps the operator from trying what would fail and lets it explain why to the user. `generate --all` keeps these fields.

### What the AI sees of each route (NestJS)

The fields come from what the route already declares. There is nothing to install or configure:

| The route uses | What is read |
| --- | --- |
| A `class-validator` DTO | Types, enums, limits, optional fields, inheritance, `PartialType` and nested DTOs. For lists of DTOs, use `@Type(() => Item)`, which `class-validator` already requires |
| An `@nestjs/swagger` DTO | The same, plus each field's `description`. Works with `@ApiProperty`, the Swagger plugin and `@ApiBody({ type })` |
| A Zod schema | `@Body({ schema })` and `@Query({ schema })` in NestJS 12, and `nestjs-zod` DTOs (Zod 3 or 4) |

Limits and formats go to the model as guidance. Your application is what refuses a wrong value, with its own message.

Without any of these (`@Body() data: any`, an interface, or a class without decorators), the action exists but the AI would have to guess the fields. The startup log and `dolfinhos doctor` list those actions.

You can also create capabilities that aren't routes, with `defineTool` (`kind`, `risk`, `tags`, Zod `parameters` and `execute`).

## Analysis queries

An operator answers "how much did we sell each month?" with queries your application declares, never with free SQL. The company comes from the server's context, not from the model, so always filter by `tenantId`.

```ts
const salesByMonth = defineQuery({
  name: 'sales_by_month',
  title: 'Sales by month',
  description: 'Total sold and target for each month.',
  parameters: z.object({ months: z.number().int().min(1).max(24).default(6) }),
  columns: [
    { key: 'month', label: 'Month' },
    { key: 'sold', label: 'Sold', type: 'money' },
    { key: 'target', label: 'Target', type: 'money' },
  ],
  run: ({ months }, { tenantId, limit }) => repo.salesByMonth(tenantId, months, limit),
});

createOrchestrator({ capabilities: [...capabilities, ...analysisTools([salesByMonth])], ... });
```

Each query becomes a read tool with the `analise` tag, so you can give it only to operators in that area. The model can ask for a display with `mostrar: { como: 'barras', titulo: '...' }`. The options are `tabela` (table), `barras` (bars), `linhas` (lines) and `pizza` (pie). It sees at most 50 rows, while the screen gets an artifact with up to 500 rows in `tool.result`. Only the declared columns go through. Your own tools can show something too, by returning `withArtifact(output, artifact)`.
