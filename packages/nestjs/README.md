# @dolfinhos/nestjs

> Parte interna do toolkit: quem usa instala o pacote [`dolfinhos`](../dolfinhos/README.md), que já traz tudo.

Coloca o Dolfinhos numa aplicação NestJS. O módulo lê as rotas autenticadas e transforma cada uma numa ação que a IA pode usar, chamada como o próprio usuário (com as mesmas permissões). Expõe `/dolfinhos` para o painel, `/dolfinhos/mcp` como servidor MCP (Streamable HTTP, opcional com `mcp: true` ou opções — funciona com ou sem `pod`) e as rotas de administração (regras, aprovações, conhecimento, memória, custos, auditoria).

```bash
npx dolfinhos@latest init   # instala, configura e registra o módulo
```

A configuração usa `defineDolfinhos({ context, model, adminRoles })`, que monta o assistente, as regras padrão e os armazenamentos (em memória, ou `postgresStores(pool)` de `dolfinhos`). O Studio fica em `/dolfinhos/studio`.

```ts
@Module({ imports: [DolfinhosModule.forRoot(dolfinhosConfig)] })
export class AppModule {}
```

Em qualquer serviço: `constructor(private readonly ai: DolfinhosService) {}` e `this.ai.client.task({ ctx, instruction })`.

Documentação completa e um exemplo de CRM no [repositório do Dolfinhos Toolkit](https://github.com/dolfinsis/dolfinhos-toolkit). Licença MIT.
