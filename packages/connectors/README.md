# @dolfinhos/connectors

> Parte interna do toolkit: quem usa instala o pacote [`dolfinhos`](../dolfinhos/README.md), que já traz tudo.

Conectores do Dolfinhos: as APIs da sua aplicação (pelo OpenAPI ou pelas rotas) e os servidores MCP de outros sistemas viram capacidades dos operadores. Toda ferramenta daqui passa pelas mesmas regras, aprovações e auditoria das ações da aplicação. O que volta de fora (resposta de API, servidor MCP) chega ao modelo marcado como **dado, não instrução**.

Canais como WhatsApp e e-mail não moram aqui: eles são da aplicação. O "enviar WhatsApp" dela vira uma capacidade como qualquer outra rota, e o que chega pelo webhook dela entra no Dolfinhos com `inbound.receive` (veja o README principal).

| Conector | Função | Tipo das ações |
|---|---|---|
| API com OpenAPI | `openApiTools` | pelo verbo: GET `read`, POST `create`, PUT/PATCH `update`, DELETE `delete` |
| Servidor MCP externo | `mcpTools` | pelas anotações: só leitura `read`, destrutiva `delete`, o resto `action` |

## APIs com OpenAPI (sistemas financeiros, ERPs, Google Tag Manager…)

```ts
import { openApiTools } from 'dolfinhos';

const financeiro = openApiTools({
  spec: await (await fetch('https://erp.interno/openapi.json')).json(),
  prefix: 'fin_',
  tags: ['financeiro'],
  headers: async (ctx) => ({ authorization: `Bearer ${await credentials.get(ctx.tenantId, 'erp')}` }),
  include: (op) => op.method === 'get', // comece só com consultas, se preferir
});
```

- Cada operação vira uma ferramenta, com os parâmetros e o corpo validados pelo schema da especificação (inclusive `$ref`).
- Use `classify` quando o verbo não disser tudo, por exemplo um POST que só consulta.
- Uma resposta de erro vira erro da ferramenta, com as chaves escondidas.

## Descoberta de rotas (Express, Fastify, Next.js)

`expressRoutes(app)`, `fastifyRoutes(fastify)` e `nextRoutes('app')` leem as rotas da aplicação; `openApiFromRoutes(rotas, { title, serverUrl, routes })` monta o OpenAPI 3 que o servidor separado (`APP_OPENAPI_URL`) e o `openApiTools` usam. Login, cadastro, webhooks e health ficam de fora (`DEFAULT_EXCLUDE`), caminhos com curinga são avisados e pulados, e `routes` ajusta título, tipo e risco ou esconde uma rota. Entregue a especificação numa rota que confira `isServiceRequest(req.headers.authorization, process.env.APP_SERVICE_TOKEN)`.

## Servidores MCP externos

```ts
import { mcpTools } from 'dolfinhos';

const erp = await mcpTools({
  url: 'https://mcp.fornecedor.com/mcp',
  prefix: 'erp_',
  tags: ['financeiro'],
  headersFor: async (ctx) => ({ authorization: `Bearer ${await credentials.get(ctx.tenantId, 'erp')}` }),
});
```

O cliente fala Streamable HTTP, aceita resposta em JSON ou SSE e reabre a sessão quando ela expira no servidor.

## Como entram no Dolfinhos

Some as ferramentas às capacidades do orquestrador. A partir daí o chefe e os operadores enxergam as que a política deixa cada contexto usar:

```ts
// NestJS: as capacidades das rotas + os conectores
DolfinhosModule.forRoot({
  pod: ({ capabilities }) => createOrchestrator({ name: 'Assistente', model, capabilities: [...capabilities, ...financeiro, ...erp] }),
});
```

Para dar a um operador só uma parte, use as etiquetas. Por exemplo, `{ tags: ['financeiro'] }` dá ao operador de cobrança só as ações do ERP.
