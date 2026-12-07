# dolfinhos

Atalho para [`@dolfinhos/cli`](https://www.npmjs.com/package/@dolfinhos/cli). Na pasta de uma aplicação NestJS:

```bash
npx dolfinhos init
```

O comando instala e configura o Dolfinhos: pergunta o provedor e a chave, cria `src/dolfinhos.config.ts`, registra o módulo e grava a chave no `.env`. Depois, suba a aplicação e abra `/dolfinhos/studio`. Os outros comandos (`doctor`, `generate`, `eval`) funcionam igual: `npx dolfinhos doctor`.

Documentação completa no [repositório do Dolfinhos Toolkit](https://github.com/dolfinsis/dolfinhos-toolkit). Licença MIT.
