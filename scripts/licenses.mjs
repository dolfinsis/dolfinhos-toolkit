import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Texto das licenças de quem foi embutido num bundle, a partir das entradas do metafile do esbuild. */
export function licensesOf(inputs, root) {
  const found = new Map();
  for (const input of inputs) {
    const dir = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1];
    if (!dir || found.has(dir) || !existsSync(join(root, dir, 'package.json'))) continue;
    const pkg = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
    const file = readdirSync(join(root, dir)).find((name) => /^(licen[cs]e|copying)/i.test(name));
    found.set(dir, `${pkg.name} ${pkg.version} (${pkg.license ?? 'sem licença declarada'})\n\n${file ? readFileSync(join(root, dir, file), 'utf8').trim() : ''}`);
  }
  return { count: found.size, text: [...new Set(found.values())].sort().join(`\n\n${'-'.repeat(70)}\n\n`) };
}
