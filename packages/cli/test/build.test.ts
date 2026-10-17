import { describe, it, expect } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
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
    // The theme is applied by an inline script in <head>, before the app loads, so a dark page never flashes light.
    const head = html.slice(0, html.indexOf('</head>'));
    expect(head).toMatch(/<script[^>]*>try\{var t=localStorage\.getItem\('flowerd:theme'\)/);
    expect(head.indexOf('flowerd:theme')).toBeLessThan(html.indexOf('schema.js'));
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
});

// A stand-in explorer: `nuxt generate` either writes a minimal generated site (copying public/ as Nuxt does) or
// hangs until it is interrupted. Fast, and it lets the tests interrupt a build part-way.
const generatedHtml = '<!DOCTYPE html><html><head><link rel="stylesheet" href="/assets/s.css" crossorigin>'
  + '<script type="module" src="/assets/a.js" crossorigin></script></head><body><div id="__nuxt"></div>'
  + '<script>window.__NUXT__={};window.__NUXT__.config={public:{mode:"static"},app:{baseURL:"/",buildId:"x",buildAssetsDir:"/assets/",cdnURL:""}}</script></body></html>';
function fakeExplorer(behaviour: 'generate' | 'hang'): string {
  const explorer = mkdtempSync(join(tmpdir(), 'flowerd-explorer-'));
  mkdirSync(join(explorer, 'public')); writeFileSync(join(explorer, 'public', 'schema.json'), 'committed sample');
  writeFileSync(join(explorer, 'package.json'), '{"name":"@flowerd/explorer","type":"module"}');
  mkdirSync(join(explorer, 'node_modules', 'nuxt', 'bin'), { recursive: true });
  writeFileSync(join(explorer, 'node_modules', 'nuxt', 'package.json'), '{"name":"nuxt","bin":{"nuxt":"bin/nuxt.mjs"}}');
  writeFileSync(join(explorer, 'node_modules', 'nuxt', 'bin', 'nuxt.mjs'), behaviour === 'hang'
    ? "import { writeFileSync } from 'node:fs'; writeFileSync('started', ''); setInterval(() => {}, 1000);\n"
    : 'import { cpSync, mkdirSync, writeFileSync } from "node:fs"; mkdirSync(".output/public/assets", { recursive: true });\n'
      + 'cpSync("public", ".output/public", { recursive: true }); writeFileSync(".output/public/assets/a.js", "");\n'
      + `writeFileSync(".output/public/index.html", ${JSON.stringify(generatedHtml)});\n`);
  return explorer;
}
const fakeEnv = (explorer: string): NodeJS.ProcessEnv => { const env: NodeJS.ProcessEnv = { ...process.env, FLOWERD_EXPLORER_DIR: explorer }; delete env['DATABASE_URL']; return env; };

describe('flowerd build output handling', { timeout: 60_000 }, () => {
  it('writes the document only into the output directory, with a marker', () => {
    const explorer = fakeExplorer('generate');
    const out = join(mkdtempSync(join(tmpdir(), 'flowerd-build-')), 'dist');
    const r = spawnSync('node', [bin, 'build', '--schema', tinyDoc, '-o', out], { encoding: 'utf8', env: fakeEnv(explorer) });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(explorer, 'public', 'schema.json'), 'utf8')).toBe('committed sample');
    expect(JSON.parse(readFileSync(join(out, 'schema.json'), 'utf8'))).toEqual(JSON.parse(readFileSync(tinyDoc, 'utf8')));
    const window: Record<string, unknown> = {};
    runInNewContext(readFileSync(join(out, 'schema.js'), 'utf8'), { window });
    expect(window['__FLOWERD_SCHEMA__']).toEqual(JSON.parse(readFileSync(tinyDoc, 'utf8')));
    expect(JSON.parse(readFileSync(join(out, '.flowerd-build'), 'utf8'))).toMatchObject({ tool: 'flowerd' });
  });
  it('leaves the explorer and the output untouched when interrupted mid-build (exit 130)', async () => {
    const explorer = fakeExplorer('hang');
    const out = join(mkdtempSync(join(tmpdir(), 'flowerd-build-')), 'dist');
    const child = spawn('node', [bin, 'build', '--schema', tinyDoc, '-o', out], { env: fakeEnv(explorer), stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = ''; child.stderr.on('data', (d) => { stderr += String(d); });
    for (let i = 0; i < 200 && !existsSync(join(explorer, 'started')); i++) await new Promise((res) => setTimeout(res, 50));
    expect(existsSync(join(explorer, 'started'))).toBe(true);
    child.kill('SIGINT');
    const code = await new Promise<number | null>((res) => child.on('exit', (c) => res(c)));
    expect(code).toBe(130); expect(stderr).toMatch(/interrupted/);
    expect(readFileSync(join(explorer, 'public', 'schema.json'), 'utf8')).toBe('committed sample');
    expect(existsSync(out)).toBe(false);
  });
  it('reports another running Nuxt build of the explorer instead of a generic failure, without building', () => {
    for (const where of [['.nuxt', 'nuxt.lock'], ['node_modules', '.cache', 'nuxt', 'output-1a2b3c4d.lock']]) {
      const explorer = fakeExplorer('generate');
      mkdirSync(join(explorer, ...where.slice(0, -1)), { recursive: true });
      // This test process stands in for the live holder.
      writeFileSync(join(explorer, ...where), JSON.stringify({ pid: process.pid, startedAt: Date.now(), command: 'build', cwd: explorer }));
      const out = join(mkdtempSync(join(tmpdir(), 'flowerd-build-')), 'dist');
      const r = spawnSync('node', [bin, 'build', '--schema', tinyDoc, '-o', out], { encoding: 'utf8', env: fakeEnv(explorer) });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(`another flowerd/nuxt build is running in ${explorer}; wait for it and retry`);
      expect(existsSync(join(explorer, '.output'))).toBe(false); expect(existsSync(out)).toBe(false);
    }
  });
  it('a running dev server\'s lock does not block a build, nor does a build lock with NUXT_IGNORE_LOCK=1 or NUXT_LOCK=0', () => {
    const explorer = fakeExplorer('generate');
    mkdirSync(join(explorer, '.nuxt'));
    writeFileSync(join(explorer, '.nuxt', 'nuxt.lock'), JSON.stringify({ pid: process.pid, startedAt: Date.now(), command: 'dev', cwd: explorer }));
    const out = () => join(mkdtempSync(join(tmpdir(), 'flowerd-build-')), 'dist');
    const r = spawnSync('node', [bin, 'build', '--schema', tinyDoc, '-o', out()], { encoding: 'utf8', env: fakeEnv(explorer) });
    expect(r.status, r.stderr).toBe(0);
    const cache = join(explorer, 'node_modules', '.cache', 'nuxt'); mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, 'output-1a2b3c4d.lock'), JSON.stringify({ pid: process.pid, startedAt: Date.now(), command: 'build', cwd: explorer }));
    for (const opt of [{ NUXT_IGNORE_LOCK: '1' }, { NUXT_LOCK: '0' }]) {
      const r2 = spawnSync('node', [bin, 'build', '--schema', tinyDoc, '-o', out()], { encoding: 'utf8', env: { ...fakeEnv(explorer), ...opt } });
      expect(r2.status, r2.stderr).toBe(0);
    }
  });
  it('ignores a lock left by a process that has exited', () => {
    const explorer = fakeExplorer('generate');
    mkdirSync(join(explorer, '.nuxt'));
    const gone = spawnSync('node', ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout;
    writeFileSync(join(explorer, '.nuxt', 'nuxt.lock'), JSON.stringify({ pid: Number(gone), startedAt: Date.now(), command: 'build', cwd: explorer }));
    const out = join(mkdtempSync(join(tmpdir(), 'flowerd-build-')), 'dist');
    const r = spawnSync('node', [bin, 'build', '--schema', tinyDoc, '-o', out], { encoding: 'utf8', env: fakeEnv(explorer) });
    expect(r.status, r.stderr).toBe(0);
  });
  it('refuses a non-empty directory without a marker, even one shaped like a site, and leaves it untouched', () => {
    const explorer = fakeExplorer('generate');
    const dir = mkdtempSync(join(tmpdir(), 'flowerd-build-'));
    for (const f of ['index.html', 'schema.json', 'other.txt']) writeFileSync(join(dir, f), `keep ${f}`);
    const r = spawnSync('node', [bin, 'build', '--schema', tinyDoc, '-o', dir], { encoding: 'utf8', env: fakeEnv(explorer) });
    expect(r.status).toBe(2); expect(r.stderr).toMatch(/refusing.*\.flowerd-build marker/);
    expect(readdirSync(dir).sort()).toEqual(['index.html', 'other.txt', 'schema.json']);
    expect(readFileSync(join(dir, 'other.txt'), 'utf8')).toBe('keep other.txt');
  });
  it('replaces a previous flowerd build cleanly', () => {
    const explorer = fakeExplorer('generate');
    const out = join(mkdtempSync(join(tmpdir(), 'flowerd-build-')), 'dist');
    const build = () => spawnSync('node', [bin, 'build', '--schema', tinyDoc, '-o', out], { encoding: 'utf8', env: fakeEnv(explorer) });
    expect(build().status).toBe(0);
    writeFileSync(join(out, 'stale.txt'), 'x'); mkdirSync(join(out, 'assets', 'old'));
    const r = build();
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(out, 'stale.txt'))).toBe(false); expect(existsSync(join(out, 'assets', 'old'))).toBe(false);
    expect(readdirSync(out).sort()).toEqual(['.flowerd-build', 'assets', 'index.html', 'schema.js', 'schema.json']);
  });
});

describe('flowerd serve signals', { timeout: 60_000 }, () => {
  it('Ctrl-C during the --prod build exits 130 with "interrupted", not "nuxt build failed"', async () => {
    const explorer = fakeExplorer('hang');
    const child = spawn('node', [bin, 'serve', '--prod', '--url', 'postgres://u:p@127.0.0.1:1/db', '--port', '39999'], { env: fakeEnv(explorer), stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = ''; child.stderr.on('data', (d) => { stderr += String(d); });
    for (let i = 0; i < 200 && !existsSync(join(explorer, 'started')); i++) await new Promise((res) => setTimeout(res, 50));
    child.kill('SIGINT');
    const code = await new Promise<number | null>((res) => child.on('exit', (c) => res(c)));
    expect(code).toBe(130); expect(stderr).toMatch(/interrupted/); expect(stderr).not.toMatch(/nuxt build failed/);
  });
});
