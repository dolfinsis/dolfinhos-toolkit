#!/usr/bin/env node
import { startStandalone } from './server.js';

startStandalone().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
