import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: ['src/index.ts', 'src/bin.ts'],
    format: ['esm'],
    dts: { entry: 'src/index.ts' },
    // A página tem o próprio build em dist/web: não apagar.
    clean: ['**/*', '!web/**'],
    sourcemap: true,
    target: 'es2022',
    external: [/^@nestjs\//, /^@dolfinhos\//, 'reflect-metadata', 'rxjs', 'pg'],
  },
  {
    // A página do Studio: React e as telas num arquivo só, servido em /studio.
    entry: { studio: 'src/web/main.tsx' },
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
