import { createDolfinhos, createInMemoryAdapter, createOrchestrator, openaiProvider, toFetchHandler } from 'dolfinhos';

const pod = createOrchestrator({ name: 'Assistente', capabilities: [], model: openaiProvider().model('k', 'gpt-x') });

export const POST = toFetchHandler(createDolfinhos({ pod, memory: createInMemoryAdapter() }), { getContext: () => ({ userId: 'ana' }) });
