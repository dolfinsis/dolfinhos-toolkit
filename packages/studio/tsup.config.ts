import { copyFile } from 'node:fs/promises';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.tsx'],
  format: ['esm', 'cjs'],
  // Os rostos e o desenho de tabelas e gráficos vão no bundle: a aplicação instala só o Studio.
  dts: { resolve: [/^@dolfinhos\/(avatar|react)/] },
  noExternal: [/^@dolfinhos\/(avatar|react)/],
  external: ['react'],
  clean: true,
  sourcemap: true,
  target: 'es2022',
  banner: { js: "'use client';" },
  // O CSS vai como arquivo: a aplicação importa `@dolfinhos/studio/styles.css` e ajusta as variáveis.
  onSuccess: () => copyFile('src/styles.css', 'dist/styles.css'),
});
