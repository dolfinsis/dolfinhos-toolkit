# @dolfinhos/connectors

Conectores do Dolfinhos: o que fica fora da sua aplicação vira capacidade dos operadores. Toda ferramenta daqui passa pelas mesmas regras, aprovações e auditoria das ações da aplicação. Tudo que vem de fora (página, API, servidor MCP) chega ao modelo marcado como **dado, não instrução**.

Sem dependências além do `@dolfinhos/core`.

| Conector | Função | Tipo das ações |
|---|---|---|
| Internet | `webTools` | `read` |
| API com OpenAPI | `openApiTools` | pelo verbo: GET `read`, POST `create`, PUT/PATCH `update`, DELETE `delete` |
| Servidor MCP externo | `mcpTools` | pelas anotações: só leitura `read`, destrutiva `delete`, o resto `action` |
| WhatsApp (API oficial ou Evolution API) | `whatsappCloud`, `evolution`, `messagingTools`, `replyToMessages` | `send` |
| E-mail (SMTP) | `emailTools`, `sendSmtp` | `send` |

As ações `send` falam com alguém de fora, então as regras padrão do toolkit pedem aprovação antes de enviar.

## Internet

```ts
import { webTools, braveSearch } from '@dolfinhos/connectors';

const internet = webTools({
  search: braveSearch({ apiKey: process.env.BRAVE_API_KEY! }), // ou tavilySearch; sem provedor, só lê páginas
  domains: async (ctx) => ({ deny: ['concorrente.com'] }),     // por empresa, se quiser
});
```

- **`internet_buscar`:** busca com o provedor. Os resultados de sites bloqueados nem aparecem.
- **`internet_ler_pagina`:** lê o texto de uma página.

A leitura é protegida contra SSRF:
- Só `http` e `https`, sem usuário e senha na URL.
- Bloqueia rede interna, `localhost`, link-local (metadados de nuvem), CGNAT e faixas reservadas, inclusive IPv4 escrito dentro de IPv6.
- O IP é conferido **na hora de conectar**, então um DNS que troca a resposta não engana a checagem.
- Cada redirecionamento é conferido de novo.
- Limites de tempo (10 s) e tamanho (2 MB).

## APIs com OpenAPI (sistemas financeiros, ERPs, Google Tag Manager…)

```ts
import { openApiTools } from '@dolfinhos/connectors';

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

## Servidores MCP externos

```ts
import { mcpTools } from '@dolfinhos/connectors';

const erp = await mcpTools({
  url: 'https://mcp.fornecedor.com/mcp',
  prefix: 'erp_',
  tags: ['financeiro'],
  headersFor: async (ctx) => ({ authorization: `Bearer ${await credentials.get(ctx.tenantId, 'erp')}` }),
});
```

O cliente fala Streamable HTTP, aceita resposta em JSON ou SSE e reabre a sessão quando ela expira no servidor.

## WhatsApp

Os provedores entregam a mensagem no mesmo formato (`ChannelMessage`). Trocar de provedor é trocar o adaptador: o operador e a aplicação não mudam.

```ts
import { whatsappCloud, evolution, messagingTools, replyToMessages } from '@dolfinhos/connectors';

const whatsapp = whatsappCloud({ phoneNumberId, accessToken, appSecret, verifyToken });
// ou: evolution({ baseUrl: 'https://evo.suaempresa.com', instance: 'suporte', apiKey, webhookToken })

// Ferramenta para os operadores mandarem mensagens (pede aprovação pelas regras padrão).
const enviar = messagingTools({ adapter: whatsapp, canSendTo: async (to, ctx) => (await ehCliente(to, ctx)) || 'Só clientes cadastrados.' });

// Webhook (Express): confere a origem e responde com o bot.
app.get('/webhooks/whatsapp', (req, res) => {
  const challenge = whatsapp.challenge(req.query);
  challenge ? res.send(challenge) : res.sendStatus(403);
});
app.post('/webhooks/whatsapp', express.raw({ type: '*/*' }), async (req, res) => {
  if (!whatsapp.verify({ rawBody: req.body, headers: req.headers, query: req.query })) return res.sendStatus(401);
  res.sendStatus(200); // responda logo; o provedor reenvia se demorar
  await replyToMessages(JSON.parse(req.body.toString()), {
    adapter: whatsapp,
    dolfinhos,
    pod: 'bot',
    ctx: (m) => ({ tenantId: 'empresa-1', actor: { type: 'service', id: 'whatsapp' }, channel: 'bot' }),
    history: (m) => conversaGuardada(m.from),
  });
});
```

- **API oficial (Meta):** o webhook é conferido pela assinatura `X-Hub-Signature-256` com o segredo do app. `challenge` responde à verificação do painel da Meta, e `downloadMedia` baixa fotos e áudios recebidos.
- **Evolution API (v2):** ela não assina os webhooks. Configure a URL com `?token=<webhookToken>` ou o cabeçalho `x-webhook-token`. Sem `webhookToken`, `verify` recusa tudo.
- **`replyToMessages`:**
  - Responde só conversas individuais com texto; ajuste com `accept`.
  - Quando o bot pede aprovação, nada sai agora: a resposta vai depois, pela caixa de aprovações (`onRunFinished`).

## E-mail

```ts
import { emailTools } from '@dolfinhos/connectors';

const email = emailTools({
  smtp: async (ctx) => ({ host: 'smtp.empresa.com', user: 'atendimento@empresa.com', pass: await credentials.get(ctx.tenantId, 'smtp'), from: 'Atendimento <atendimento@empresa.com>' }),
});
```

- **Conexão:** usa STARTTLS na porta 587 ou TLS direto na porta 465, e por padrão recusa servidor sem criptografia.
- **Conteúdo:** assunto e corpo vão em UTF-8.
- **Segurança:** endereços e assuntos com quebra de linha são recusados, para ninguém injetar cabeçalhos.
- **Ainda não:** receber e-mail (IMAP) e Gmail ou Microsoft 365 com OAuth.

## Como entram no Dolfinhos

Some as ferramentas às capacidades do orquestrador. A partir daí o chefe e os operadores enxergam as que a política deixa cada contexto usar:

```ts
// NestJS: as capacidades das rotas + os conectores
DolfinhosModule.forRoot({
  pod: ({ capabilities }) => createOrchestrator({ name: 'Assistente', model, capabilities: [...capabilities, ...internet, ...financeiro, ...erp, ...enviar, ...email] }),
});
```

Para dar a um operador só uma parte, use as etiquetas. Por exemplo, `{ tags: ['whatsapp', 'chamados'] }` dá ao operador de atendimento o envio de WhatsApp e as ações de chamados.
