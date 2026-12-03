# @dolfinhos/nestjs

Coloca o Dolfinhos numa aplicação NestJS. O módulo lê as rotas autenticadas e transforma cada uma numa ação que a IA pode usar, chamada como o próprio usuário (com as mesmas permissões). Expõe `/dolfinhos` para o painel, `/dolfinhos/mcp` como servidor MCP (Streamable HTTP, opcional com `mcp: true` ou opções — funciona com ou sem `pod`) e as rotas de administração (regras, aprovações, conhecimento, memória, custos, auditoria).

```bash
npm install @dolfinhos/nestjs @dolfinhos/core @dolfinhos/server ai zod
npx dolfinhos init     # cria src/dolfinhos/dolfinhos.config.ts
npx dolfinhos generate # títulos e descrições das ações
```

```ts
@Module({ imports: [DolfinhosModule.forRoot(dolfinhosConfig)] })
export class AppModule {}
```

Em qualquer serviço: `constructor(private readonly ai: DolfinhosService) {}` e `this.ai.client.task({ ctx, instruction })`.

Documentação completa no [repositório do Dolfinhos Toolkit](https://github.com/dolfinsis/dolfinhos-toolkit). Licença MIT.
