# @dolfinhos/server

> Parte interna do toolkit: quem usa instala o pacote [`dolfinhos`](../dolfinhos/README.md), que já traz tudo.

O cliente do Dolfinhos no backend: `createDolfinhos` recebe o pod e os armazenamentos e devolve um objeto usado em qualquer lugar. Responde o painel em SSE, conversa pelo backend (bots, jobs), guarda regras por empresa, auditoria, uso e custos, caixa de aprovações, eventos e automações.

```bash
npm install dolfinhos
```

```ts
import { createDolfinhos, toFetchHandler, toFetchMcpHandler } from 'dolfinhos';

const ai = createDolfinhos({ pod, memory, settings, audit, usage, pricing, mcp: { name: 'meu-app', readOnly: true } });

// Rota do painel (Next.js, Hono, Bun…)
export const POST = toFetchHandler(ai, { getContext: (req) => contextoDoLogin(req) });

// Endpoint MCP Streamable HTTP (Claude, Gemini, Cursor…)
export const mcpPost = toFetchMcpHandler(ai.mcp!, { getContext: (req) => contextoDoLogin(req) });

// Num bot ou job
const resultado = await ai.chat({ ctx, message: 'Quais negócios estão parados?' });
```

Também é possível usar `createMcpServer({ name, capabilities, policies, settings, audit, knowledge })` sozinho (sem `pod` nem chave de LLM no backend).

Os armazenamentos em memória (`createInMemory…`) são para experimentar; em produção, use `postgresStores(pool)`.

Documentação completa no [repositório do Dolfinhos Toolkit](https://github.com/dolfinsis/dolfinhos-toolkit). Licença MIT.
