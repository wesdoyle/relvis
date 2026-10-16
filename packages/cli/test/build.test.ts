import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const bin = fileURLToPath(new URL('../bin/flowerd.mjs', import.meta.url));
const tinyDoc = fileURLToPath(new URL('../../core/fixtures/tiny.json', import.meta.url));
const committedSchema = fileURLToPath(new URL('../../../apps/explorer/public/schema.json', import.meta.url));
const run = (...args: string[]) => {
  const env = { ...process.env }; delete env['DATABASE_URL'];
  return spawnSync('node', [bin, ...args], { encoding: 'utf8', env });
};

describe('flowerd build', { timeout: 300_000 }, () => {
  it('generates a relocatable static site and replaces stale output (Review Focus 5)', () => {
    const before = readFileSync(committedSchema);
    const out = join(mkdtempSync(join(tmpdir(), 'flowerd-build-')), 'dist');
    const r = run('build', '--schema', tinyDoc, '-o', out);
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(out, 'index.html'))).toBe(true); expect(existsSync(join(out, 'schema.json'))).toBe(true);
    expect(JSON.parse(readFileSync(join(out, 'schema.json'), 'utf8'))).toEqual(JSON.parse(readFileSync(tinyDoc, 'utf8')));
    const html = readFileSync(join(out, 'index.html'), 'utf8');
    expect(html).not.toMatch(/["'(=]\/assets\//); expect(html).not.toMatch(/type="module"/);
    const window: Record<string, unknown> = {};
    runInNewContext(readFileSync(join(out, 'schema.js'), 'utf8'), { window });
    expect((window['__FLOWERD_SCHEMA__'] as { catalog: { tables: unknown[] } }).catalog.tables).toHaveLength(7);
    expect(readFileSync(committedSchema).equals(before)).toBe(true);
    writeFileSync(join(out, 'stale.txt'), 'x');
    const r2 = run('build', '--schema', tinyDoc, '-o', out);
    expect(r2.status, r2.stderr).toBe(0); expect(existsSync(join(out, 'stale.txt'))).toBe(false);
    expect(readdirSync(join(out, 'assets')).length).toBeGreaterThan(0);
    expect(readFileSync(committedSchema).equals(before)).toBe(true);
  });
  it('rejects an invalid document without touching the explorer', () => {
    const before = readFileSync(committedSchema);
    const bad = join(mkdtempSync(join(tmpdir(), 'flowerd-build-')), 'bad.json'); writeFileSync(bad, '{"version":9}');
    const out = join(dirname(bad), 'out');
    const r = run('build', '--schema', bad, '-o', out);
    expect(r.status).toBe(2); expect(r.stderr).toMatch(/not a valid schema document/);
    expect(existsSync(out)).toBe(false); expect(readFileSync(committedSchema).equals(before)).toBe(true);
  });
  it('restores the explorer schema.json when the Nuxt build fails', () => {
    // A stand-in explorer whose `nuxt` records what public/schema.json held during the build, then fails.
    const explorer = mkdtempSync(join(tmpdir(), 'flowerd-explorer-'));
    mkdirSync(join(explorer, 'public')); writeFileSync(join(explorer, 'public', 'schema.json'), 'committed');
    writeFileSync(join(explorer, 'package.json'), '{"name":"@flowerd/explorer","type":"module"}');
    mkdirSync(join(explorer, 'node_modules', 'nuxt', 'bin'), { recursive: true });
    writeFileSync(join(explorer, 'node_modules', 'nuxt', 'package.json'), '{"name":"nuxt","bin":{"nuxt":"bin/nuxt.mjs"}}');
    writeFileSync(join(explorer, 'node_modules', 'nuxt', 'bin', 'nuxt.mjs'),
      "import { copyFileSync } from 'node:fs'; copyFileSync('public/schema.json', 'seen.json'); process.exit(1);\n");
    const out = join(mkdtempSync(join(tmpdir(), 'flowerd-build-')), 'dist');
    const env: NodeJS.ProcessEnv = { ...process.env, FLOWERD_EXPLORER_DIR: explorer }; delete env['DATABASE_URL'];
    const r = spawnSync('node', [bin, 'build', '--schema', tinyDoc, '-o', out], { encoding: 'utf8', env });
    expect(r.status).toBe(1); expect(r.stderr).toMatch(/nuxt generate failed/);
    expect(JSON.parse(readFileSync(join(explorer, 'seen.json'), 'utf8')).catalog.tables).toHaveLength(7);
    expect(readFileSync(join(explorer, 'public', 'schema.json'), 'utf8')).toBe('committed');
    expect(existsSync(out)).toBe(false);
  });
  it('refuses an output directory that is not a previous build', () => {
    const dir = mkdtempSync(join(tmpdir(), 'flowerd-build-')); writeFileSync(join(dir, 'notes.md'), 'keep me');
    const r = run('build', '--schema', tinyDoc, '-o', dir);
    expect(r.status).toBe(2); expect(r.stderr).toMatch(/refusing/); expect(existsSync(join(dir, 'notes.md'))).toBe(true);
  });
});
