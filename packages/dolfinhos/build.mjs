// Junta os pacotes internos em um só, com o AI SDK e o zod dentro. Rode depois do build deles.
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rollup } from 'rollup';
import { dts } from 'rollup-plugin-dts';
import { build } from 'tsup';
import { licensesOf } from '../../scripts/licenses.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, 'dist');
process.chdir(here);
rmSync(dist, { recursive: true, force: true });

const web = join(here, '../nestjs/dist/web');
if (!existsSync(join(web, 'studio.js'))) throw new Error('A página do Studio não foi construída: rode o build dos outros pacotes antes.');

const common = { config: false, clean: false, silent: true, sourcemap: false, metafile: true, esbuildOptions: (o) => void (o.keepNames = true) };
/** Só pode ficar como import o que a aplicação já tem: o resto quebraria na máquina de quem instala. */
const fromApp = /^(@nestjs\/(common|core)|react|react\/jsx-runtime|reflect-metadata)$/;
const fromAppTypes = /^zod(\/v4)?$/;
function check(file, ids, ok) {
  const left = ids.filter((id) => !id.startsWith('.') && !isBuiltin(id) && !ok(id));
  if (left.length) throw new Error(`dist/${file} importa ${[...new Set(left)].join(', ')}, que não vai no pacote.`);
}

const inputs = [];
/** Constrói e guarda o que entrou, para as licenças. */
async function bundle(options) {
  await build({ ...common, ...options });
  for (const format of options.format) {
    const file = join(dist, `metafile-${format}.json`);
    const meta = JSON.parse(readFileSync(file, 'utf8'));
    inputs.push(...Object.keys(meta.inputs));
    for (const [name, output] of Object.entries(meta.outputs)) {
      check(name, output.imports.filter((i) => i.external).map((i) => i.path), (id) => fromApp.test(id));
    }
    rmSync(file);
  }
}

// O caminho único de cada pacote evita que os tipos saiam repetidos.
const paths = Object.fromEntries([
  ...['core', 'server', 'connectors', 'providers', 'nestjs', 'react', 'studio', 'avatar'].map((n) => [`@dolfinhos/${n}`, [`../${n}/dist/index.d.ts`]]),
  ['@dolfinhos/core/protocol', ['../core/dist/protocol.d.ts']],
  ['@dolfinhos/db-postgres', ['../adapters/postgres/dist/index.d.ts']],
  ['@dolfinhos/avatar/react', ['../avatar/dist/react.d.ts']],
  ['ai', ['./node_modules/ai/dist/index.d.ts']],
  ['json-schema', ['./node_modules/@types/json-schema/index.d.ts']],
]);
// Servidor: só CommonJS, para a aplicação nunca carregar duas cópias (o ESM abaixo aponta para ele).
await bundle({
  entry: { index: 'src/index.ts', nestjs: 'src/nestjs.ts' },
  format: ['cjs'],
  target: 'node20',
  platform: 'node',
  splitting: true,
  shims: true,
  noExternal: [/^(?!@nestjs\/|reflect-metadata$|rxjs$)/],
  external: [/^@nestjs\//, 'reflect-metadata', 'rxjs'],
});
for (const name of ['index', 'nestjs']) writeFileSync(join(dist, `${name}.js`), `export * from './${name}.cjs';\n`);

await bundle({
  entry: { react: 'src/react.ts', studio: 'src/studio.ts' },
  format: ['esm', 'cjs'],
  target: 'es2022',
  splitting: true,
  noExternal: [/^@dolfinhos\//],
  external: ['react'],
  banner: { js: "'use client';" },
  // `keepNames` impediria o empacotador da aplicação de tirar o que ela não usa (o desenho dos dolfinhos pesa).
  esbuildOptions: () => {},
});

await bundle({
  entry: { cli: '../cli/src/cli.ts' },
  format: ['esm'],
  target: 'node20',
  noExternal: [/^@dolfinhos\//, 'ai', 'zod'],
  banner: { js: '#!/usr/bin/env node' },
});

// Tipos: junta os nossos e os do AI SDK. O que é da aplicação (Nest, React, zod) fica de fora.
const types = await rollup({
  input: { index: 'src/index.ts', nestjs: 'src/nestjs.ts', react: 'src/react.ts', studio: 'src/studio.ts' },
  // eventsource-parser só aparece em tipos do AI SDK que não usamos; a conferência abaixo garante que saiu.
  external: (id) => isBuiltin(id) || fromApp.test(id) || fromAppTypes.test(id) || /^eventsource-parser/.test(id),
  treeshake: { moduleSideEffects: false },
  plugins: [dts({ respectExternal: true, compilerOptions: { paths, preserveSymlinks: false } })],
});
for (const ext of ['ts', 'cts']) {
  const { output } = await types.write({ dir: dist, entryFileNames: `[name].d.${ext}`, chunkFileNames: `types-[hash].d.${ext}` });
  const own = new Set(output.map((file) => file.fileName));
  for (const file of output) check(file.fileName, file.imports.filter((id) => !own.has(id)), (id) => fromApp.test(id) || fromAppTypes.test(id));
}

cpSync(web, join(dist, 'web'), { recursive: true });
for (const name of ['react', 'studio']) cpSync(join(here, `../${name}/dist/styles.css`), join(dist, `${name}.css`));
const licenses = licensesOf(inputs, here);
writeFileSync(join(dist, 'LICENSES.txt'), licenses.text);
console.log(`dolfinhos: ${licenses.count} pacotes de terceiros embutidos.`);
