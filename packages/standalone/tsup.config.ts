import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/bin.ts'],
  format: ['esm'],
  dts: { entry: 'src/index.ts' },
  clean: true,
  sourcemap: true,
  target: 'es2022',
  external: [/^@nestjs\//, /^@dolfinhos\//, 'reflect-metadata', 'rxjs', 'pg'],
});
