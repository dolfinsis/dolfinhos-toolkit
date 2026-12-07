import { createPostgresAdapter } from './index.js';
import { createPostgresAuditStore, createPostgresSettingsStore } from './governance.js';
import { createPostgresUsageStore } from './usage.js';
import { createPostgresFactStore, createPostgresKnowledgeStore } from './knowledge.js';
import { createPostgresOperatorStore } from './operators.js';
import { createPostgresMemoryItemStore } from './memory-items.js';
import { createPostgresJobQueue } from './queue.js';
import { createPostgresTaskStore } from './board.js';
import { createPostgresEventBus, type PostgresEventBusOptions } from './bus.js';
import { createPostgresReportStore } from './reports.js';
import { createPostgresCatalogStore } from './catalog.js';
import type { PgQueryable } from './index.js';

/**
 * Todos os armazenamentos do Dolfinhos num Postgres (schema `dolfinhos`), no
 * formato que o `defineDolfinhos({ stores })` espera. As tabelas são criadas
 * ao subir. Com um `pg.Pool`, os avisos também valem entre instâncias.
 */
export function postgresStores(client: PgQueryable & { connect?: unknown }) {
  return {
    memory: createPostgresAdapter({ client, table: 'dolfinhos.sessions' }),
    settings: createPostgresSettingsStore({ client }),
    audit: createPostgresAuditStore({ client }),
    usage: createPostgresUsageStore({ client }),
    knowledge: createPostgresKnowledgeStore({ client }),
    facts: createPostgresFactStore({ client }),
    memoryItems: createPostgresMemoryItemStore({ client }),
    queue: createPostgresJobQueue({ client }),
    board: createPostgresTaskStore({ client }),
    operators: createPostgresOperatorStore({ client }),
    reports: createPostgresReportStore({ client }),
    catalog: createPostgresCatalogStore({ client }),
    ...(typeof client.connect === 'function' ? { bus: createPostgresEventBus({ client: client as PostgresEventBusOptions['client'] }) } : {}),
  };
}
