# @dolfinhos/core

> Parte interna do toolkit: quem usa instala o pacote [`dolfinhos`](../dolfinhos/README.md), que já traz tudo.

O núcleo do Dolfinhos: agentes, tools com Zod, políticas do que a IA faz sozinha, pergunta ou nunca faz, orquestrador que cria especialistas sob demanda, base de conhecimento, memória e contagem de uso. Roda no servidor, com o [AI SDK](https://ai-sdk.dev) e qualquer provedor que ele suporte.

```bash
npm install dolfinhos
```

```ts
import { createOrchestrator, defineTool } from 'dolfinhos';
import { z } from 'zod';

const criarContato = defineTool({
  name: 'criar_contato',
  title: 'Criar contato',
  kind: 'create',
  description: 'Cadastra um contato.',
  parameters: z.object({ nome: z.string() }),
  execute: async ({ nome }, ctx) => contatos.criar(ctx.tenantId, nome),
});

const pod = createOrchestrator({ name: 'Assistente', capabilities: [criarContato], model });
```

Ações que mudam dados pedem aprovação por padrão. Para servir o pod por HTTP use `createDolfinhos`; em NestJS, `dolfinhos/nestjs` descobre as rotas da aplicação sozinho.

Documentação completa no [repositório do Dolfinhos Toolkit](https://github.com/dolfinsis/dolfinhos-toolkit). Licença MIT.
