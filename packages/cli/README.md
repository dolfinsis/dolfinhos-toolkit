# @dolfinhos/cli

Comandos do Dolfinhos para aplicações NestJS e Next.js.

```bash
npm install -D @dolfinhos/cli
npx dolfinhos init      # cria a configuração em src/dolfinhos/
npx dolfinhos generate  # escreve títulos e descrições das ações em dolfinhos.capabilities.json
npx dolfinhos openapi --next app --server https://app.suaempresa.com.br  # Next.js: rotas do App Router em dolfinhos-openapi.json
```

O `generate` pede as descrições à própria aplicação rodando (rota `/dolfinhos/capabilities/describe`) e preserva o que você já editou à mão. Revise o arquivo e faça commit dele: é o que a IA lê.

Documentação completa no [repositório do Dolfinhos Toolkit](https://github.com/dolfinsis/dolfinhos-toolkit). Licença MIT.
