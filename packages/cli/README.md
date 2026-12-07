# @dolfinhos/cli

Comandos do Dolfinhos para aplicações NestJS e Next.js. O pacote `dolfinhos` é um atalho para este: `npx dolfinhos` e `npx @dolfinhos/cli` rodam o mesmo comando.

```bash
npx dolfinhos@latest init   # NestJS: instala, cria src/dolfinhos.config.ts, registra o módulo e grava a chave no .env
npx dolfinhos doctor --url http://localhost:3000/dolfinhos --token <token de um admin>  # confere Studio, login, ações e modelo
npx dolfinhos generate      # escreve títulos e descrições das ações em dolfinhos.capabilities.json
npx dolfinhos openapi --next app --server https://app.suaempresa.com.br  # Next.js: rotas do App Router em dolfinhos-openapi.json
```

O `init` aceita `--yes` (sem perguntas, com os padrões), `--provider deepseek|anthropic|openai` e `--skip-install`. Rodar de novo não duplica nada.

O `generate` pede as descrições à própria aplicação rodando (rota `/dolfinhos/capabilities/describe`) e preserva o que você já editou à mão. Revise o arquivo e faça commit dele: é o que a IA lê.

Documentação completa no [repositório do Dolfinhos Toolkit](https://github.com/dolfinsis/dolfinhos-toolkit). Licença MIT.
