# dolfinhos

Dolfinhos adds an AI assistant to an application you already have. The assistant works through your existing routes, signed in as the person who is asking, and your rules decide what it may do on its own, what needs approval and what is off limits.

```bash
npx dolfinhos@latest init
```

Run it in a NestJS project. It asks for a provider (Anthropic, OpenAI or DeepSeek) and a key, installs the package, creates `src/dolfinhos.config.ts`, registers the module and saves the key in `.env`. Then start your application and open `/dolfinhos/studio`.

By default, reading is free and any change asks for approval. Every action goes to the audit log.

## What you import

| Import | What it has |
| --- | --- |
| `dolfinhos` | The engine: agents, rules, approvals, audit, AI providers, Postgres, OpenAPI and MCP |
| `dolfinhos/nestjs` | `DolfinhosModule`, `defineDolfinhos` and the decorators |
| `dolfinhos/react` | `DolfinhosAssistant` (the assistant on your screens, with `dolfinhos/react/styles.css`), `DolfinhosProvider`, `useDolfinhos` and the operator avatars |
| `dolfinhos/studio` | The administration screens (with `dolfinhos/studio/styles.css`) |

The package installs no dependencies. The AI SDK and Zod are bundled, so your application can use other versions of them, or none. NestJS and React come from your application. Licenses of the bundled code are in `dist/LICENSES.txt`.

## Requirements

- Node 20 or later
- NestJS 11 or 12, for `dolfinhos/nestjs`
- Postgres in production. Without it, everything stays in memory and disappears on restart

The Studio is in English or Portuguese, following the browser language. Server messages are in Brazilian Portuguese for now.

Documentation, an example CRM and the FastAPI and Spring Boot versions are in the [Dolfinhos Toolkit repository](https://github.com/dolfinsis/dolfinhos-toolkit). MIT license.
