// Builds the static sites the Playwright suite runs against, with the real `verdant build`: pagila and the synthetic
// 500-table fixture, into e2e-sites/<name>/ (gitignored). `verdant build` refuses an output directory inside the
// explorer package, so each site is built into a temporary directory and then copied here.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = (p) => fileURLToPath(new URL(`../../../${p}`, import.meta.url));
const bin = root('packages/cli/bin/verdant.mjs');
const sites = fileURLToPath(new URL('../e2e-sites/', import.meta.url));
const only = process.argv.slice(2);
const all = [['pagila', 'pagila.json'], ['synthetic', 'synthetic-500.json']];

const tmp = mkdtempSync(join(tmpdir(), 'verdant-e2e-'));
try {
  for (const [name, doc] of all.filter(([n]) => !only.length || only.includes(n))) {
    const out = join(tmp, name);
    const r = spawnSync(process.execPath, [bin, 'build', '--schema', root(`packages/core/fixtures/${doc}`), '-o', out], { stdio: 'inherit' });
    if (r.status !== 0) process.exit(r.status ?? 1);
    rmSync(join(sites, name), { recursive: true, force: true });
    mkdirSync(sites, { recursive: true });
    cpSync(out, join(sites, name), { recursive: true });
    console.error(`e2e site: ${join(sites, name)}`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
