#!/usr/bin/env node
import { startEmbedded, startStandalone } from './server.js';

(process.env.DOLFINHOS_EMBEDDED_SECRET ? startEmbedded() : startStandalone()).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
