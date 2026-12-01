// Compatibilidade com a 0.1: o handler agora é o próprio cliente `createDolfinhos`.
import { createDolfinhos, type Dolfinhos, type DolfinhosConfig } from './client.js';
import type { ServerContext } from '@dolfinhos/core';

export type DolfinhosHandlerOptions<TCtx extends object = ServerContext> = DolfinhosConfig<TCtx>;
export type DolfinhosHandler<TCtx extends object = ServerContext> = Dolfinhos<TCtx>;
export const createDolfinhosHandler = createDolfinhos;
