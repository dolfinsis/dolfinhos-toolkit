// Junta o @dolfinhos/standalone e tudo o que ele usa num arquivo só, e o põe
// dentro dos pacotes Python e Java. Rode depois do build dos pacotes.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { licensesOf } from './licenses.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(root, 'packages/standalone/package.json'), 'utf8'));
const targets = ['python/src/dolfinhos/engine', 'java/src/main/resources/dolfinhos/engine'];

// Os três pacotes saem juntos, com a mesma versão.
for (const [file, pattern] of [['python/pyproject.toml', /^version = "(.+)"$/m], ['java/pom.xml', /<artifactId>dolfinhos-spring-boot-starter<\/artifactId>\s*<version>(.+)<\/version>/]]) {
  const found = readFileSync(join(root, file), 'utf8').match(pattern)?.[1];
  if (found !== version) throw new Error(`${file} está na versão ${found}, e o motor na ${version}. Deixe as duas iguais.`);
}

const { outputFiles, metafile } = await build({
  absWorkingDir: root,
  entryPoints: ['packages/standalone/dist/bin.js'],
  outfile: 'engine.mjs',
  write: false,
  bundle: true,
  minify: true,
  keepNames: true, // o Nest usa o nome das classes
  platform: 'node',
  target: 'node20',
  format: 'esm',
  metafile: true,
  // Opcionais do Nest e do pg: eles tentam carregar e seguem sem.
  external: ['@nestjs/websockets', '@nestjs/websockets/*', '@nestjs/microservices', '@nestjs/microservices/*', 'class-transformer', 'class-transformer/*', 'class-validator', 'pg-native'],
  banner: {
    js: "import{createRequire as __cr}from'node:module';import{fileURLToPath as __fu}from'node:url';import{dirname as __dn}from'node:path';const require=__cr(import.meta.url),__filename=__fu(import.meta.url),__dirname=__dn(__filename);",
  },
});

// As licenças de quem vai dentro do arquivo precisam ir junto.
const licenses = licensesOf(Object.keys(metafile.inputs), root);

const web = join(root, 'packages/nestjs/dist/web');
if (!existsSync(join(web, 'studio.js'))) throw new Error('A página do Studio não foi construída: rode o build antes.');
for (const target of targets.map((t) => join(root, t))) {
  rmSync(target, { recursive: true, force: true });
  mkdirSync(join(target, 'web'), { recursive: true });
  writeFileSync(join(target, 'engine.mjs'), outputFiles[0].contents);
  for (const file of ['studio.js', 'studio.css']) cpSync(join(web, file), join(target, 'web', file));
  writeFileSync(join(target, 'LICENSES.txt'), licenses.text);
}
console.log(`Motor ${version}: ${(outputFiles[0].contents.length / 1e6).toFixed(1)} MB, ${licenses.count} pacotes de terceiros.`);
