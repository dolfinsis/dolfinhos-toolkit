# @dolfinhos/cli

> Parte interna do toolkit: quem usa instala o pacote [`dolfinhos`](../dolfinhos/README.md), que já traz tudo.

Os comandos do `npx dolfinhos`, para aplicações NestJS e Next.js.

```bash
npx dolfinhos@latest init   # NestJS: instala, cria src/dolfinhos.config.ts, registra o módulo e grava a chave no .env
npx dolfinhos doctor --url http://localhost:3000/dolfinhos --token <token de um admin>  # confere Studio, login, ações e modelo
npx dolfinhos generate      # escreve títulos e descrições das ações em dolfinhos.capabilities.json
npx dolfinhos rules record --url <...> --token <...> --roles ADMIN,VENDEDOR  # fixa o que cada papel pode fazer; no CI, rules check
npx dolfinhos openapi --next app --server https://app.suaempresa.com.br  # Next.js: rotas do App Router em dolfinhos-openapi.json
```

O `init` aceita `--yes` (sem perguntas, com os padrões), `--provider deepseek|anthropic|openai` e `--skip-install`. Rodar de novo não duplica nada.

O `generate` pede as descrições à própria aplicação rodando (rota `/dolfinhos/capabilities/describe`) e preserva o que você já editou à mão. Revise o arquivo, apague o `"reviewed": false` do que conferiu e faça commit dele: é o que a IA lê.

Documentação completa no [repositório do Dolfinhos Toolkit](https://github.com/dolfinsis/dolfinhos-toolkit). Licença MIT.
