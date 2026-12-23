# @dolfinhos/providers

> Parte interna do toolkit: quem usa instala o pacote [`dolfinhos`](../dolfinhos/README.md), que já traz tudo.

Provedores de IA prontos para o Dolfinhos: DeepSeek, Claude (Anthropic) e ChatGPT (OpenAI). Cada um monta o modelo do AI SDK com a chave da empresa, testa a chave antes de salvar e lista os modelos de texto que ela enxerga, para a empresa escolher.

```bash
npm install dolfinhos
```

```ts
import { anthropicProvider, createModelRouter, deepseekProvider, openaiProvider } from 'dolfinhos';

const models = createModelRouter({
  providers: {
    deepseek: deepseekProvider({ defaults: { assistente: 'deepseek-flash', bot: 'deepseek-flash' } }),
    anthropic: anthropicProvider({ defaults: { assistente: 'claude-opus-5-5', bot: 'claude-opus-5-5' } }),
    openai: openaiProvider(),
  },
  roles: { assistente: { label: 'Assistente' }, bot: { label: 'Bot de atendimento' } },
  credentials, // chaves das empresas
  settings,    // onde fica a escolha de cada empresa
  platform: { provider: 'deepseek', apiKey: process.env.DEEPSEEK_API_KEY },
});

// Em cada agente:
model: ({ ctx }) => models.model(ctx.tenantId, 'assistente'),
```

O ChatGPT usa a API de Chat Completions (a conversa não fica guardada na OpenAI). Ajustes por modelo, como tirar a temperatura onde ela não é aceita, ficam com os provedores do AI SDK.

Documentação completa no [repositório do Dolfinhos Toolkit](https://github.com/dolfinsis/dolfinhos-toolkit). Licença MIT.
