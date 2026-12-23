import { copyFile } from 'node:fs/promises';
import { defineConfig } from 'tsup';

// O protocolo do core é embutido no bundle: o frontend não precisa instalar
// @dolfinhos/core (nem o AI SDK) para usar o React SDK.
export default defineConfig({
  entry: ['src/index.tsx'],
  format: ['esm', 'cjs'],
  dts: { resolve: [/^@dolfinhos\/core/] },
  noExternal: [/^@dolfinhos\/core/],
  external: ['react'],
  clean: true,
  sourcemap: true,
  target: 'es2022',
  // O CSS vai como arquivo: a aplicação importa e ajusta as variáveis.
  onSuccess: () => copyFile('src/styles.css', 'dist/styles.css'),
  banner: { js: "'use client';" },
});
