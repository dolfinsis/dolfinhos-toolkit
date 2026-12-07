import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: ['src/index.ts'],
    format: ['esm', 'cjs'],
    dts: true,
    // A página tem o próprio build em dist/web: não apagar.
    clean: ['**/*', '!web/**'],
    sourcemap: true,
    target: 'es2022',
    // `import.meta.url` no CJS e `__dirname` no ESM, para achar dist/web.
    shims: true,
    external: [/^@nestjs\//, 'reflect-metadata', 'rxjs'],
  },
  {
    // A página do Studio: React, as telas e a conversa num arquivo só.
    entry: { studio: 'src/studio/web/main.tsx' },
    outDir: 'dist/web',
    format: ['iife'],
    outExtension: () => ({ js: '.js' }),
    platform: 'browser',
    target: 'es2020',
    minify: true,
    clean: true,
    noExternal: [/.*/],
    define: { 'process.env.NODE_ENV': '"production"' },
  },
]);
