import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The installed @verdant/explorer package; VERDANT_EXPLORER_DIR overrides it (another checkout, tests). */
export function explorerDir(): string {
  const override = process.env['VERDANT_EXPLORER_DIR'];
  if (override) return resolve(override);
  return dirname(fileURLToPath(import.meta.resolve('@verdant/explorer/package.json')));
}

/** The explorer's own `nuxt` CLI script, run with this Node binary (no npx, no shell). */
export function nuxtBin(explorer: string): string {
  const pkgPath = createRequire(join(explorer, 'package.json')).resolve('nuxt/package.json');
  const bin = (JSON.parse(readFileSync(pkgPath, 'utf8')) as { bin: string | Record<string, string> }).bin;
  return join(dirname(pkgPath), typeof bin === 'string' ? bin : (bin['nuxt'] ?? Object.values(bin)[0] ?? ''));
}
