import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { defaultDocumentPath } from '../src/discover.ts';

const bin = fileURLToPath(new URL('../bin/verdant.mjs', import.meta.url));
const fixture = (name: string) => fileURLToPath(new URL(`../../core/fixtures/${name}.json`, import.meta.url));
const tiny = fixture('tiny');
const synthetic = fixture('synthetic-500');

/**
 * The environment without anything that names a database or a document, so discovery sees only what a test sets.
 * NODE_ENV=test and TEST, inherited from vitest, would make citty's logger swallow the usage text the help tests read.
 */
function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('PG') || ['DATABASE_URL', 'VERDANT_SCHEMA', 'NODE_ENV', 'TEST'].includes(k)) delete env[k];
  return { ...env, ...extra };
}
const runIn = (cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) => spawnSync('node', [bin, ...args], { encoding: 'utf8', env, cwd });
const run = (...args: string[]) => runIn(process.cwd(), cleanEnv(), ...args);
// Resolved, because a spawned process reports its working directory with symlinks (macOS /var) resolved.
const tempDir = () => realpathSync(mkdtempSync(join(tmpdir(), 'verdant-context-')));
// Under CI consola prints help through its basic reporter, which keeps citty's markdown backticks around command names
// and may colour the text; matching the plain words keeps the assertions the same everywhere.
const helpText = (s: string) => s.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g'), '').replace(/`/g, '');

describe('verdant context answers', () => {
  it('overview text starts with the provenance line and links the map', () => {
    const r = run('context', 'overview', '--schema', tiny);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.startsWith('tiny · extracted 2026-10-16 (dump) · ')).toBe(true);
    expect(r.stdout).toContain('Explorer: ?view=map');
  });
  it('overview markdown starts with the heading', () => {
    const r = run('context', 'overview', '--schema', tiny, '--format', 'md');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.startsWith('# overview — tiny\n')).toBe(true);
  });
  it('overview json is the answer object', () => {
    const r = run('context', 'overview', '--schema', tiny, '--format', 'json');
    expect(r.status, r.stderr).toBe(0);
    const a = JSON.parse(r.stdout);
    expect(a.query.kind).toBe('overview');
    expect(typeof a.tokens).toBe('number');
  });
  it('focus with --depth 2 links the focus view at that depth', () => {
    const r = run('context', 'focus', 'app.users', '--depth', '2', '--schema', tiny);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('Explorer: ?view=focus&t=app.users&d=2&views=1\n');
  });
  it('path reports the hops', () => {
    const r = run('context', 'path', 'app.tasks', 'app.teams', '--schema', tiny);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('(2 hops)');
  });
  it('search finds columns', () => {
    const r = run('context', 'search', 'email', '--schema', tiny);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('app.users.email');
  });
  it('findings answers for a cluster', () => {
    const r = run('context', 'findings', 'analytics:customer', '--schema', synthetic);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('Findings for cluster analytics:customer');
  });
  it('--budget bounds the answer', () => {
    // Above the overview's floor (five clusters and the whole findings summary, about 320 tokens on synthetic-500), which a budget may not cut.
    const r = run('context', 'overview', '--schema', synthetic, '--budget', '400', '--format', 'json');
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout).tokens).toBeLessThanOrEqual(400);
  });
  it('warns when the document is stale, unless --stale-days allows its age', () => {
    const fresh = run('context', 'overview', '--schema', tiny);
    expect(fresh.status, fresh.stderr).toBe(0);
    expect(fresh.stdout).toMatch(/^warning: this document is \d+ days old; re-extract for current structure$/m);
    const allowed = run('context', 'overview', '--schema', tiny, '--stale-days', '100000');
    expect(allowed.status, allowed.stderr).toBe(0);
    expect(allowed.stdout).not.toContain('days old');
  });
});

describe('verdant context usage errors', () => {
  it('names the nearest tables for an unknown one', () => {
    const r = run('context', 'focus', 'app.user', '--schema', tiny);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/unknown table "app\.user"; did you mean: app\.users/);
  });
  it('offers the nearest table even when the mistyped id contains it', () => {
    // A pasted id with trailing whitespace: the message quotes it, so a check on the message text would hide the hint.
    const r = run('context', 'focus', 'app.users ', '--schema', tiny);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/unknown table "app\.users "; did you mean: app\.users/);
  });
  it('does not repeat the candidates of an ambiguous cluster name', () => {
    const r = run('context', 'findings', 'customer', '--schema', synthetic);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/matches several clusters: analytics:customer, .*; use the id$/m);
    expect(r.stderr).not.toContain('did you mean');
  });
  it.each([
    [['focus', 'app.users', '--depth', '4'], /invalid --depth "4": use 1, 2 or 3/],
    [['overview', '--format', 'xml'], /invalid --format "xml": use text, md or json/],
    [['overview', '--budget', '0'], /invalid --budget "0": must be an integer >= 1/],
    [['overview', '--budget', 'abc'], /invalid --budget "abc": must be an integer >= 1/],
    [['overview', '--stale-days', '0'], /invalid --stale-days "0": must be an integer >= 1/],
    [['path', 'app.tasks', 'app.teams', 'app.users'], /unexpected argument "app\.users"/],
    [['overview', '--password', 'secret'], /there is no --password flag/],
    [['overview', '--live'], /provide --url \(or DATABASE_URL\), connection flags such as --host \(or PG\* variables\)/],
  ])('rejects %j', (args, message) => {
    const r = run('context', ...args, '--schema', tiny);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(message);
  });
  it('rejects an empty --schema as a live target before anything connects', () => {
    const dir = tempDir();
    const r = runIn(dir, cleanEnv({ DATABASE_URL: 'postgres://u@127.0.0.1:1/db' }), 'context', 'overview', '--live', '--schema', '');
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/--schema must name a file/);
    expect(r.stderr).not.toMatch(/127\.0\.0\.1|ECONNREFUSED|connect/);
  });
});

describe('verdant context document discovery', () => {
  it('explains what it tried when nothing is found', () => {
    const r = runIn(tempDir(), cleanEnv(), 'context', 'overview');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('no schema document found: pass --schema, set VERDANT_SCHEMA, or create one of ./verdant/schema.json, ./schema.json');
    expect(r.stderr).toContain('create one with: verdant extract --host <host> --dbname <db> --user <user> -o verdant/schema.json');
  });
  it('finds ./schema.json', () => {
    const dir = tempDir();
    copyFileSync(tiny, join(dir, 'schema.json'));
    const r = runIn(dir, cleanEnv(), 'context', 'overview');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.startsWith('tiny · ')).toBe(true);
  });
  it('prefers ./verdant/schema.json over ./schema.json', () => {
    const dir = tempDir();
    copyFileSync(tiny, join(dir, 'schema.json'));
    mkdirSync(join(dir, 'verdant'));
    copyFileSync(synthetic, join(dir, 'verdant', 'schema.json'));
    const r = runIn(dir, cleanEnv(), 'context', 'overview');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.startsWith('synthetic · ')).toBe(true);
  });
  it('prefers VERDANT_SCHEMA over both local files', () => {
    const dir = tempDir();
    copyFileSync(tiny, join(dir, 'schema.json'));
    mkdirSync(join(dir, 'verdant'));
    copyFileSync(tiny, join(dir, 'verdant', 'schema.json'));
    const r = runIn(dir, cleanEnv({ VERDANT_SCHEMA: synthetic }), 'context', 'overview');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.startsWith('synthetic · ')).toBe(true);
  });
  it('prefers --schema over VERDANT_SCHEMA', () => {
    const r = runIn(tempDir(), cleanEnv({ VERDANT_SCHEMA: synthetic }), 'context', 'overview', '--schema', tiny);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.startsWith('tiny · ')).toBe(true);
  });
  it('resolves a relative --schema against the working directory', () => {
    const dir = tempDir();
    copyFileSync(tiny, join(dir, 'here.json'));
    const r = runIn(dir, cleanEnv(), 'context', 'overview', '--schema', 'here.json');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.startsWith('tiny · ')).toBe(true);
  });
  it('takes the last of a repeated --schema', () => {
    const r = run('context', 'overview', '--schema', tiny, '--schema', synthetic);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.startsWith('synthetic · ')).toBe(true);
  });
  it('rejects an empty --schema instead of falling through to discovery', () => {
    const dir = tempDir();
    copyFileSync(tiny, join(dir, 'schema.json'));
    const r = runIn(dir, cleanEnv(), 'context', 'overview', '--schema', '');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`cannot read ${dir} (--schema)`);
  });
  it('treats an empty VERDANT_SCHEMA as unset', () => {
    const dir = tempDir();
    copyFileSync(tiny, join(dir, 'schema.json'));
    const r = runIn(dir, cleanEnv({ VERDANT_SCHEMA: '' }), 'context', 'overview');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.startsWith('tiny · ')).toBe(true);
  });
  it('names the variable when VERDANT_SCHEMA points at a missing file', () => {
    const dir = tempDir();
    const r = runIn(dir, cleanEnv({ VERDANT_SCHEMA: 'missing.json' }), 'context', 'overview');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`cannot read ${join(dir, 'missing.json')} (VERDANT_SCHEMA)`);
  });
  it('names the flag when --schema points at a missing file', () => {
    const dir = tempDir();
    const r = runIn(dir, cleanEnv(), 'context', 'overview', '--schema', 'missing.json');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`cannot read ${join(dir, 'missing.json')} (--schema)`);
  });
  it('exits 1 for a document that does not parse', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'schema.json'), '{"version": 1}');
    const r = runIn(dir, cleanEnv(), 'context', 'overview');
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/is not a valid schema document/);
  });
  it('links to the static site when the document sits next to a build marker', () => {
    const dir = tempDir();
    copyFileSync(tiny, join(dir, 'schema.json'));
    writeFileSync(join(dir, '.verdant-build'), '{"tool":"verdant"}\n');
    const r = runIn(dir, cleanEnv(), 'context', 'overview');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`Explorer: ${pathToFileURL(dir + sep).href}index.html?view=map`);
  });
});

describe('defaultDocumentPath', () => {
  it('is an existing ./verdant/schema.json first', () => {
    const dir = tempDir();
    mkdirSync(join(dir, 'verdant'));
    copyFileSync(tiny, join(dir, 'verdant', 'schema.json'));
    copyFileSync(tiny, join(dir, 'schema.json'));
    expect(defaultDocumentPath(dir)).toBe(join(dir, 'verdant', 'schema.json'));
  });
  it('then an existing ./schema.json', () => {
    const dir = tempDir();
    copyFileSync(tiny, join(dir, 'schema.json'));
    expect(defaultDocumentPath(dir)).toBe(join(dir, 'schema.json'));
  });
  it('else ./verdant/schema.json, which need not exist yet', () => {
    const dir = tempDir();
    expect(defaultDocumentPath(dir)).toBe(join(dir, 'verdant', 'schema.json'));
  });
});

describe('verdant context help', () => {
  it('lists the five queries', () => {
    const r = run('context', '--help');
    expect(r.status, r.stderr).toBe(0);
    for (const sub of ['overview', 'focus', 'path', 'search', 'findings']) expect(helpText(r.stdout)).toMatch(new RegExp(`^\\s*${sub}\\s{2,}\\S`, 'm'));
    expect(r.stdout).toContain('The join path between two tables through declared foreign keys');
  });
  it('documents --depth on focus', () => {
    const r = run('context', 'focus', '--help');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('--depth');
    expect(r.stdout).toContain('--schema');
  });
  it('is listed at the top level', () => {
    const r = run('--help');
    expect(r.status, r.stderr).toBe(0);
    expect(helpText(r.stdout)).toMatch(/^\s*context\s{2,}\S/m);
  });
});
