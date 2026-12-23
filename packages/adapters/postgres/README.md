# @dolfinhos/db-postgres

> Parte interna do toolkit: quem usa instala o pacote [`dolfinhos`](../../dolfinhos/README.md), que já traz tudo.

Armazenamentos do Dolfinhos no Postgres: sessões, regras por empresa, auditoria, uso, base de conhecimento (busca de texto em português, sem depender de acento nem de extensão) e memória de fatos. Recebe qualquer cliente com `query(text, values)` no formato do `pg`.

```bash
npm install dolfinhos pg
```

```ts
import pg from 'pg';
import { createPostgresAdapter, createPostgresKnowledgeStore, createPostgresUsageStore } from 'dolfinhos';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const memory = createPostgresAdapter({ client: pool, table: 'dolfinhos.sessions' });
const knowledge = createPostgresKnowledgeStore({ client: pool });
const usage = createPostgresUsageStore({ client: pool });
```

Cada armazenamento tem `migrate()` (o módulo NestJS chama ao subir). Para rodar na sua ferramenta de migração, use `createSessionsTableSQL`, `createGovernanceTablesSQL`, `createUsageTableSQL` e `createKnowledgeTablesSQL`.

Documentação completa no [repositório do Dolfinhos Toolkit](https://github.com/dolfinsis/dolfinhos-toolkit). Licença MIT.
