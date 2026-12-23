# Dolfinhos Toolkit

Dolfinhos adds an AI assistant to an application you already have. The assistant works through your existing routes, signed in as the person who is asking, and your rules decide what it may do on its own, what needs approval and what is off limits.

It installs into NestJS, FastAPI and Spring Boot applications. You don't write a tool for each endpoint or run a separate service.

## How it works

1. **Reads your routes.** Each authenticated route becomes an action the AI can use, with the fields the route already declares.
2. **Checks your rules.** Before every action, a rule answers `auto` (run it), `ask` (wait for a person) or `deny`. By default, reading is free and any change asks first.
3. **Calls your API.** The request carries the user's own login, so your permissions, validation and business logic still apply.
4. **Keeps a record.** The audit log shows who asked, what changed, who approved it and which rule decided.

## Get started

You need an API key from Anthropic, OpenAI or DeepSeek.

| Your application | Requirements | Guide |
| --- | --- | --- |
| [NestJS](#nestjs) | NestJS 11 or 12, Node 20+ | [Getting started](docs/getting-started.md#nestjs) |
| [Python](#python-fastapi) | FastAPI 0.115+, Python 3.10+ | [Python guide](python/README.md) |
| [Java](#java-spring-boot) | Spring Boot 3 or 4 with Spring MVC, Java 17+ | [Java guide](java/README.md) |

> The Python and Java packages are ready but not on PyPI or Maven Central yet. The single npm package described here ships with the next release.

### NestJS

```bash
npx dolfinhos@latest init
```

The command asks for a provider and a key, installs the package, creates `src/dolfinhos.config.ts`, registers the module and saves the key in `.env`. The generated config comes down to two things, who the user is and which model to use:

```ts
import { anthropicProvider } from 'dolfinhos';
import { defineDolfinhos } from 'dolfinhos/nestjs';

export const dolfinhosConfig = defineDolfinhos({
  appName: 'crm',
  // Return null for anonymous requests: they get a 401.
  context: (req) =>
    req.user
      ? {
          actor: { type: 'user', id: String(req.user.id), tenantId: req.user.companyId, roles: req.user.roles },
          tenantId: req.user.companyId,
          userId: req.user.id,
        }
      : null,
  model: anthropicProvider().model(process.env.ANTHROPIC_API_KEY ?? '', 'claude-sonnet-5-5'),
});
```

Fields come from your `class-validator` or `@nestjs/swagger` DTOs, or from Zod schemas. With the application running, `npx dolfinhos doctor` checks the setup and says what to fix.

### Python (FastAPI)

```bash
pip install dolfinhos
```

```python
import os

from dolfinhos import Dolfinhos, User


def current(user=Depends(logged_in_user)):  # the login dependency you already have
    return User(id=user.id, tenant_id=user.company_id, roles=user.roles)


Dolfinhos(app, user=current, provider="anthropic", api_key=os.environ["ANTHROPIC_API_KEY"], model="claude-sonnet-5-5")
```

### Java (Spring Boot)

```xml
<dependency>
  <groupId>com.dolfinsis</groupId>
  <artifactId>dolfinhos-spring-boot-starter</artifactId>
  <version>0.6.0</version>
</dependency>
```

```properties
dolfinhos.provider=anthropic
dolfinhos.api-key=${ANTHROPIC_API_KEY}
dolfinhos.model=claude-sonnet-5-5
```

You also declare a `DolfinhosUserResolver` bean that says who the user is. The [Java guide](java/README.md) shows it, along with the Spring Security setup and the springdoc dependency that reads your routes.

### Open the Studio

Start your application and go to `/dolfinhos/studio`. You can talk to the assistant and approve actions there. Administrators also manage rules, operators, knowledge, costs and the audit log.

To try it before touching your own code, run the [example CRM](examples/crm/README.md).

## Rules

In NestJS, rules live in the same config. When several match, the last one wins:

```ts
policies: [
  // Creating a deal is fine, unless it is worth more than 10,000.
  { match: { capability: 'deals_create' }, mode: 'auto' },
  { match: { capability: 'deals_create' }, mode: 'ask', whenInput: ({ input }) => dealValue(input) > 10_000 },
  // Sales reps never delete anything, and no company can loosen this.
  { match: { kind: 'delete', role: 'SALES' }, mode: 'deny', final: true },
],
```

Each company can add its own rules in the Studio, in all three languages. Those only make things stricter, unless your application allows otherwise. `npx dolfinhos rules check` fails your CI when a change in the rules alters what a role can do.

## What's included

- **Approvals:** the person sees what will happen before it does. A request expires, and is refused if the action changed in the meantime.
- **Operators:** each company can set up its own AI team members, with a role, a schedule and limits.
- **Knowledge and memory:** company documents, facts about people, and procedures the AI should follow.
- **Automations:** schedules start work on their own, with a queue and a task board. In NestJS, events from your application can start it too.
- **Multi-tenancy:** rules, memory, knowledge and audit are kept apart by company.
- **MCP (NestJS only):** connect external MCP servers, or expose your application as one to clients such as Claude and Cursor.
- **Assistant on your screens:** a React component that shows the assistant working on your own pages. It flies to the record, moves the card and asks for approval there. [How to add it](docs/integration.md#assistant-on-your-screens).
- **React:** hooks and screens to build the chat and the administration into your own frontend.

## Before production

- **Use Postgres.** Without it, conversations, rules and audit stay in memory and disappear on restart.
- **Always send the tenant** if your application serves more than one company. Users without one share rules, memory and approvals.
- **Expect some Portuguese.** The guides and the CLI are in English, and the Studio follows the browser language (English or Portuguese). Server messages, approval summaries and the assistant's built-in instructions are in Brazilian Portuguese for now.
- **Tested on Linux only.** macOS and Windows have not been tested yet.

The [production guide](docs/production.md) has the full checklist.

## Documentation

| Guide | What it covers |
| --- | --- |
| [Getting started](docs/getting-started.md) | Setup in each language and moving from the old `@dolfinhos/*` packages |
| [Capabilities](docs/capabilities.md) | What the AI can do, where it comes from and how to adjust it |
| [Security model](docs/security.md) | Rules, approvals, audit, guarantees and limits |
| [Agents and operators](docs/agents.md) | The assistant, when it delegates, operators and customer bots |
| [Knowledge and memory](docs/memory.md) | Documents, facts and procedures |
| [Automations and channels](docs/automations.md) | Events, schedules, the task board and incoming messages |
| [Backend, screens and MCP](docs/integration.md) | Calling it from your code, the Studio, React and MCP |
| [Production](docs/production.md) | Checklist, costs, keys and multiple instances |
| [Contributing](docs/development.md) | Running, testing and publishing this repository |

## License

[MIT](LICENSE)
