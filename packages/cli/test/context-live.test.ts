// The live first read of `verdant context`: connection flags or --live extract from the database, write the document
// where discovery would find it, then answer. Against a local container only; every run asserts the password appears
// in no output.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dockerAvailable, usePostgres } from '../../core/test/helpers/docker-pg.ts';

const bin = fileURLToPath(new URL('../bin/verdant.mjs', import.meta.url));
const tinySql = fileURLToPath(new URL('../../core/fixtures/tiny-schema.sql', import.meta.url));

/** The parent environment without anything that names a database, a password file or a document. */
function baseEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('PG') || ['DATABASE_URL', 'VERDANT_SCHEMA', 'NODE_ENV', 'TEST'].includes(k)) delete env[k];
  return { ...env, PGPASSFILE: '/nonexistent/verdant-test-pgpass', ...extra };
}
function verdant(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) {
  const r = spawnSync('node', [bin, ...args], { encoding: 'utf8', cwd, env });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, all: r.stdout + r.stderr };
}
// Resolved, because a spawned process reports its working directory with symlinks (macOS /var) resolved.
const tempDir = () => realpathSync(mkdtempSync(join(tmpdir(), 'verdant-context-live-')));
/** The container URL split into a password-free URL and the password, so the password can travel in the environment. */
function split(url: string): { href: string; password: string } {
  const u = new URL(url);
  const password = u.password;
  u.password = '';
  return { href: u.href, password };
}
const PROVENANCE = /extracted \d{4}-\d{2}-\d{2} \(live\) · usage stats read/;

describe.skipIf(!dockerAvailable())('verdant context with a live first read', () => {
  const pg = usePostgres();

  it('extracts with connection flags, writes ./verdant/schema.json, answers, and later queries read the file', () => {
    const { href, password } = split(pg.database([tinySql]));
    const dir = tempDir();
    const r = verdant(dir, baseEnv({ PGPASSWORD: password }), 'context', 'focus', 'app.users', '--url', href, '--sslmode', 'disable');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(PROVENANCE);
    expect(r.stdout).toContain('id integer NOT NULL');
    expect(r.all).not.toContain(password);
    const written = join(dir, 'verdant', 'schema.json');
    expect(r.stderr).toContain(`wrote ${written}`);
    expect(existsSync(written)).toBe(true);
    const text = readFileSync(written, 'utf8');
    expect(text).not.toContain(password);
    expect(JSON.parse(text).catalog.database.source).toBe('live');
    const second = verdant(dir, baseEnv(), 'context', 'overview');
    expect(second.status, second.stderr).toBe(0);
    expect(second.stdout).toMatch(PROVENANCE);
  });

  it('--live alone reads DATABASE_URL and never prints its password', () => {
    const url = pg.database([tinySql]);
    const { password } = split(url);
    const dir = tempDir();
    const r = verdant(dir, baseEnv({ DATABASE_URL: url }), 'context', 'overview', '--live');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(PROVENANCE);
    expect(r.all).not.toContain(password);
    expect(existsSync(join(dir, 'verdant', 'schema.json'))).toBe(true);
  });

  it('--schema names where the document is written, creating the directory, and the link stays relative', () => {
    const { href, password } = split(pg.database([tinySql]));
    const dir = tempDir();
    const r = verdant(dir, baseEnv({ PGPASSWORD: password }), 'context', 'overview', '--schema', 'custom/doc.json', '--url', href, '--sslmode', 'disable');
    expect(r.status, r.stderr).toBe(0);
    expect(r.all).not.toContain(password);
    const written = join(dir, 'custom', 'doc.json');
    expect(existsSync(written)).toBe(true);
    expect(r.stderr).toContain(`wrote ${written}`);
    expect(existsSync(join(dir, 'verdant'))).toBe(false);
    expect(r.stdout).toMatch(/^Explorer: \?view=map$/m);
  });

  it('VERDANT_SCHEMA names where the document is written', () => {
    const url = pg.database([tinySql]);
    const { password } = split(url);
    const dir = tempDir();
    const r = verdant(dir, baseEnv({ DATABASE_URL: url, VERDANT_SCHEMA: 'sub/schema.json' }), 'context', 'overview', '--live');
    expect(r.status, r.stderr).toBe(0);
    expect(r.all).not.toContain(password);
    expect(existsSync(join(dir, 'sub', 'schema.json'))).toBe(true);
    expect(existsSync(join(dir, 'verdant'))).toBe(false);
  });

  it('a connection failure is masked, exits 2 and writes nothing', () => {
    const dir = tempDir();
    const r = verdant(dir, baseEnv(), 'context', 'overview', '--url', 'postgres://u:Secret-PW-1@127.0.0.1:1/db', '--connect-timeout', '1');
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/^error: /m);
    expect(r.all).not.toContain('Secret-PW-1');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('--password with connection flags is rejected before anything connects, and the value is not echoed', () => {
    const dir = tempDir();
    const r = verdant(dir, baseEnv(), 'context', 'overview', '--url', 'postgres://u@127.0.0.1:1/db', '--password', 'Typed-On-Argv-99');
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/there is no --password flag/);
    expect(r.all).not.toContain('Typed-On-Argv-99');
    expect(readdirSync(dir)).toEqual([]);
  });
});
