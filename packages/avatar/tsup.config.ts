import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/react.tsx'],
  format: ['esm', 'cjs'],
  dts: true,
  external: ['react'],
  clean: true,
  sourcemap: true,
  target: 'es2022',
});
