# Exemplo: um CRM com IA

Um CRM pequeno em NestJS, com duas empresas, três pessoas e dados fictícios. Mostra o Dolfinhos numa aplicação que já tem login, permissões e regras próprias. Tudo fica em memória: reiniciar volta ao começo.

## Rodar

Requer Node 22+, pnpm e a chave de um provedor (Claude, DeepSeek ou ChatGPT). Na raiz do repositório:

```bash
pnpm install && pnpm build
```

```bash
cp examples/crm/.env.example examples/crm/.env
```

Preencha uma das chaves no `.env` e suba:

```bash
pnpm --filter exemplo-crm start
```

Abra `http://localhost:3000`, escolha uma pessoa (a senha de todas é `demo1234`) e entre. A página leva ao Studio, já com o login.

| Pessoa | Empresa | Papel |
| --- | --- | --- |
| Ana | acme | administra |
| Bia | acme | vende |
| Caio | beta | administra |

## O que experimentar

| Entre como | Peça | O que acontece |
| --- | --- | --- |
| Bia | "quais negócios estão abertos?" | Responde direto: consultar é livre |
| Bia | "cria um negócio de 900 reais para a Padaria Sol, batedeira" | Cria sem perguntar |
| Bia | "cria outro de 50 mil para a Oficina Lua, reforma" | Pede aprovação: passa de R$ 10 mil |
| Bia | "exclui o negócio do elevador" | Não consegue: a ação nem aparece para quem vende |
| Ana | "exclui o negócio do elevador" | Pede aprovação, com o nome do negócio no cartão |
| Ana | "avisa a Padaria Sol que o forno chegou" | Pede aprovação: mensagem para cliente sempre pergunta |
| Ana | "volta a vitrine para a fase novo" | Explica que negócio ganho está encerrado |
| Caio | "quais são os meus clientes?" | Só vê o Hotel Mar |

Depois, entre como Ana e veja no Studio a auditoria de cada alteração e a regra que decidiu.

## Onde olhar

- [src/dolfinhos.config.ts](src/dolfinhos.config.ts): quem é o usuário, as quatro regras e o modelo. É quase tudo o que o CRM precisou escrever.
- [src/controllers.ts](src/controllers.ts): rotas comuns, com o contexto de negócio em `@AiCapability`.
- [src/crm.ts](src/crm.ts): os dados e as regras. Não sabe que existe IA.
- [src/login.ts](src/login.ts): o login e o guard. O Dolfinhos só lê o usuário que o guard põe na requisição.
- [src/idempotencia.ts](src/idempotencia.ts): como não repetir uma alteração quando a mesma `Idempotency-Key` chega de novo.
- [dolfinhos.rules.json](dolfinhos.rules.json): o que cada papel pode fazer, fixado. O teste falha se uma regra mudar sem querer.
- [test/crm.test.ts](test/crm.test.ts): as situações acima, com um modelo simulado.

## O que não copiar para produção

O login, os dados e as respostas guardadas pela `Idempotency-Key` ficam em memória, e o login não limita tentativas. Na sua aplicação, use o login e o banco que ela já tem, e siga o [guia de produção](../../docs/production.md).
