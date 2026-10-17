// Hosted-connection flags, password handling and `verdant check`, against a local TLS-only container (never a
// remote instance). Every run asserts that the password appears in no output.
import { describe, it, expect, beforeAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dockerAvailable, useTlsPostgres } from '../../core/test/helpers/docker-pg.ts';

const bin = fileURLToPath(new URL('../bin/verdant.mjs', import.meta.url));
const tiny = fileURLToPath(new URL('../../core/fixtures/tiny-schema.sql', import.meta.url));
const RO_PW = 'Ro-s3cret-PW-7731';
const SU_PW = 'pw';

/** The parent environment without anything that could point at a real database or password file. */
function baseEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('PG') || k === 'DATABASE_URL' || k.startsWith('NUXT_')) delete env[k];
  return { ...env, PGPASSFILE: '/nonexistent/verdant-test-pgpass', ...extra };
}
function verdant(args: string[], opts: { env?: Record<string, string>; input?: string } = {}) {
  const r = spawnSync('node', [bin, ...args], { encoding: 'utf8', env: baseEnv(opts.env), ...(opts.input !== undefined ? { input: opts.input } : {}) });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, all: r.stdout + r.stderr };
}
const noSecrets = (text: string) => { expect(text).not.toContain(RO_PW); expect(text).not.toContain('Wrong-PW'); };

describe('connection flags without a database', () => {
  it('there is no --password flag, and the value is not echoed', () => {
    const r = verdant(['extract', '--host', 'h', '--password', 'Typed-On-Argv-99']);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/no --password flag.*PGPASSWORD.*\.pgpass.*--password-prompt.*--password-stdin/s);
    expect(r.all).not.toContain('Typed-On-Argv-99');
  });
  it('--password-prompt needs a terminal', () => {
    const r = verdant(['extract', '--host', 'h', '--password-prompt'], { input: '' });
    expect(r.status).toBe(2); expect(r.stderr).toMatch(/--password-prompt needs an interactive terminal/);
  });
  it('rejects both password flags, bad ports, timeouts and sslmodes', () => {
    expect(verdant(['extract', '--host', 'h', '--password-prompt', '--password-stdin']).stderr).toMatch(/only one of/);
    expect(verdant(['extract', '--host', 'h', '--port', 'x']).stderr).toMatch(/invalid --port/);
    expect(verdant(['extract', '--host', 'h', '--statement-timeout', '0']).stderr).toMatch(/invalid --statement-timeout/);
    expect(verdant(['extract', '--host', 'h', '--sslmode', 'nope']).stderr).toMatch(/invalid --sslmode/);
  });
  it('connection flags cannot be combined with --dump', () => {
    expect(verdant(['extract', '--dump', tiny, '--host', 'h']).stderr).toMatch(/--dump/);
  });
  it('a missing CA file is reported before connecting', () => {
    const r = verdant(['check', '--host', 'db.example.invalid', '--sslrootcert', '/nonexistent/ca.pem']);
    expect(r.status).toBe(2); expect(r.stderr).toMatch(/cannot read sslrootcert file \/nonexistent\/ca\.pem/);
  });

  it.each(['postgres://u:9?zz@db.example.invalid/app', 'postgres://u:1234/xy@db.example.invalid/app', 'jdbc:postgresql://db.example.invalid/app?user=u&password=x#zz@y'])('an ambiguous URL is rejected without echoing it: %s', (url) => {
    for (const r of [verdant(['check', '--url', url]), verdant(['extract'], { env: { DATABASE_URL: url } })]) {
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/password appears to contain an unencoded \/ \? or #; percent-encode it/);
      for (const frag of ['zz', 'xy', '1234', 'example.invalid']) expect(r.all).not.toContain(frag);
    }
  });
  it('a password in --url (not DATABASE_URL) gets a process-list notice', () => {
    const viaFlag = verdant(['check', '--url', 'postgres://u:Flag-Pw-1@127.0.0.1:1/app', '--connect-timeout', '1']);
    expect(viaFlag.stderr).toMatch(/notice: --url contains a password, which other local users can see in the process list; prefer PGPASSWORD or ~\/\.pgpass/);
    expect(viaFlag.all).not.toContain('Flag-Pw-1');
    const viaEnv = verdant(['check', '--connect-timeout', '1'], { env: { DATABASE_URL: 'postgres://u:Flag-Pw-1@127.0.0.1:1/app' } });
    expect(viaEnv.stderr).not.toMatch(/--url contains a password/);
  });
  it('serve fails at once on a missing --sslrootcert, before starting the server', () => {
    const r = spawnSync('node', [bin, 'serve', '--host', 'db.example.invalid', '--sslrootcert', '/nonexistent/ca.pem', '--port', '39997'],
      { encoding: 'utf8', env: baseEnv({ VERDANT_EXPLORER_DIR: '/nonexistent/explorer' }) });
    expect(r.status).toBe(2); expect(r.stderr).toMatch(/cannot read sslrootcert file \/nonexistent\/ca\.pem/);
  });

  it('serve hands the connection to the server through its environment: no password in argv or the connection variable', () => {
    const explorer = mkdtempSync(join(tmpdir(), 'verdant-explorer-'));
    writeFileSync(join(explorer, 'package.json'), '{"name":"@verdant/explorer","type":"module"}');
    mkdirSync(join(explorer, 'node_modules', 'nuxt', 'bin'), { recursive: true });
    writeFileSync(join(explorer, 'node_modules', 'nuxt', 'package.json'), '{"name":"nuxt","bin":{"nuxt":"bin/nuxt.mjs"}}');
    writeFileSync(join(explorer, 'node_modules', 'nuxt', 'bin', 'nuxt.mjs'), `import { writeFileSync } from 'node:fs';
const e = process.env;
writeFileSync('seen.json', JSON.stringify({ argv: process.argv, connection: e.NUXT_DATABASE_CONNECTION, password: e.PGPASSWORD, url: e.NUXT_DATABASE_URL ?? null, databaseUrl: e.DATABASE_URL ?? null }));\n`);
    const cwd = mkdtempSync(join(tmpdir(), 'verdant-cwd-'));
    writeFileSync(join(cwd, 'ca.pem'), 'x');
    const r = spawnSync('node', [bin, 'serve', '--url', `postgres://ro:${RO_PW}@db.example.com:6543/app?sslmode=verify-full`, '--sslrootcert', 'ca.pem', '--port', '39998'],
      { cwd, encoding: 'utf8', env: baseEnv({ VERDANT_EXPLORER_DIR: explorer, DATABASE_URL: `postgres://x:${RO_PW}@other/db` }) });
    expect(r.status, r.stderr).toBe(0);
    const seen = JSON.parse(readFileSync(join(explorer, 'seen.json'), 'utf8')) as { argv: string[]; connection: string; password: string; url: string | null; databaseUrl: string | null };
    expect(seen.argv.join(' ')).not.toContain(RO_PW);
    expect(seen.connection).not.toContain(RO_PW);
    expect(JSON.parse(seen.connection)).toEqual({ host: 'db.example.com', port: 6543, database: 'app', user: 'ro', sslmode: 'verify-full', sslrootcert: expect.stringMatching(/^\/.*\/ca\.pem$/), connectTimeoutSeconds: 10, statementTimeoutSeconds: 60, applicationName: 'verdant' });
    expect(seen.password).toBe(RO_PW);
    expect(seen.url).toBeNull(); expect(seen.databaseUrl).toBeNull();
    noSecrets(r.stdout + r.stderr);
  });
});

describe.skipIf(!dockerAvailable())('hosted connections from the CLI (TLS-only container)', () => {
  const pg = useTlsPostgres();
  const db = 'hosted';
  const flags = () => ['--host', 'localhost', '--port', String(pg.port), '--dbname', db, '--sslmode', 'verify-full', '--sslrootcert', pg.caFile];
  beforeAll(() => {
    pg.database([tiny], db);
    pg.sql(db, `
      CREATE ROLE verdant_ro LOGIN PASSWORD '${RO_PW}';
      ALTER ROLE verdant_ro SET default_transaction_read_only = on;
      GRANT USAGE ON SCHEMA app TO verdant_ro;
      GRANT SELECT ON app.users TO verdant_ro;
      REVOKE SELECT ON pg_catalog.pg_rewrite FROM PUBLIC;
    `);
  });
  const docTables = (stdout: string) => (JSON.parse(stdout) as { catalog: { tables: unknown[] } }).catalog.tables.length;

  it('extract with flags and PGPASSWORD; the limited role gets warnings', () => {
    const r = verdant(['extract', ...flags(), '--user', 'verdant_ro'], { env: { PGPASSWORD: RO_PW } });
    expect(r.status, r.stderr).toBe(0);
    expect(docTables(r.stdout)).toBe(7);
    expect(r.stdout).toMatch(/catalog_query_denied/);
    noSecrets(r.all);
  });

  it('-o prints a summary that counts the warnings', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'verdant-')), 'schema.json');
    const r = verdant(['extract', ...flags(), '--user', 'verdant_ro', '-o', out], { env: { PGPASSWORD: RO_PW } });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/7 tables.*1 warnings/);
    noSecrets(r.all + readFileSync(out, 'utf8'));
  });

  it('a JDBC URL in DATABASE_URL', () => {
    const r = verdant(['extract'], { env: { DATABASE_URL: `jdbc:postgresql://localhost:${pg.port}/${db}?user=verdant_ro&password=${RO_PW}&sslmode=verify-full&sslrootcert=${pg.caFile}` } });
    expect(r.status, r.stderr).toBe(0); expect(docTables(r.stdout)).toBe(7); noSecrets(r.all);
  });

  it('a libpq keyword string in --url', () => {
    const r = verdant(['extract', '--url', `host=localhost port=${pg.port} dbname=${db} user=verdant_ro sslmode=verify-full sslrootcert=${pg.caFile}`], { env: { PGPASSWORD: RO_PW } });
    expect(r.status, r.stderr).toBe(0); expect(docTables(r.stdout)).toBe(7); noSecrets(r.all);
  });

  it('PG* environment variables alone', () => {
    const r = verdant(['extract'], { env: { PGHOST: 'localhost', PGPORT: String(pg.port), PGDATABASE: db, PGUSER: 'verdant_ro', PGPASSWORD: RO_PW, PGSSLMODE: 'verify-full', PGSSLROOTCERT: pg.caFile } });
    expect(r.status, r.stderr).toBe(0); expect(docTables(r.stdout)).toBe(7); noSecrets(r.all);
  });

  it('.pgpass supplies the password; a 0644 file is skipped with a warning', () => {
    const f = join(mkdtempSync(join(tmpdir(), 'verdant-pgpass-')), 'pgpass');
    writeFileSync(f, `localhost:${pg.port}:${db}:verdant_ro:${RO_PW}\n`);
    chmodSync(f, 0o600);
    const ok = verdant(['extract', ...flags(), '--user', 'verdant_ro'], { env: { PGPASSFILE: f } });
    expect(ok.status, ok.stderr).toBe(0); expect(docTables(ok.stdout)).toBe(7); noSecrets(ok.all);
    chmodSync(f, 0o644);
    const skipped = verdant(['extract', ...flags(), '--user', 'verdant_ro'], { env: { PGPASSFILE: f } });
    expect(skipped.status).toBe(2);
    expect(skipped.stderr).toMatch(/group or world access/);
    expect(skipped.stderr).toMatch(/hint: authentication failed/);
    noSecrets(skipped.all);
  });

  it('--password-stdin', () => {
    const r = verdant(['extract', ...flags(), '--user', 'verdant_ro', '--password-stdin'], { input: `${RO_PW}\n` });
    expect(r.status, r.stderr).toBe(0); expect(docTables(r.stdout)).toBe(7); noSecrets(r.all);
  });

  it('a wrong password fails with a hint and no password in the output', () => {
    const r = verdant(['extract', ...flags(), '--user', 'verdant_ro'], { env: { PGPASSWORD: 'Wrong-PW-123' } });
    expect(r.status).toBe(2); expect(r.stderr).toMatch(/hint: authentication failed/); noSecrets(r.all);
  });

  it('the wrong CA fails with the certificate hint', () => {
    const r = verdant(['extract', ...flags(), '--user', 'verdant_ro', '--sslrootcert', pg.wrongCaFile], { env: { PGPASSWORD: RO_PW } });
    expect(r.status).toBe(2); expect(r.stderr).toMatch(/hint: the server certificate could not be verified: check --sslrootcert/); noSecrets(r.all);
  });

  it('check: the read-only role', () => {
    const r = verdant(['check', ...flags(), '--user', 'verdant_ro'], { env: { PGPASSWORD: RO_PW } });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/current user\s+verdant_ro/);
    expect(r.stdout).toMatch(/superuser\s+no/);
    expect(r.stdout).toMatch(/write access\s+none/);
    expect(r.stdout).toMatch(/read-only\s+yes/);
    expect(r.stdout).toMatch(/TLS\s+TLSv1\.[23] .*certificate and host name verified/);
    expect(r.stdout).toMatch(/catalog reads\s+denied: view dependencies/);
    expect(r.all).not.toMatch(/can modify data/);
    noSecrets(r.all);
  });

  it('check: usage stats are readable for the limited role, and a denied stats read is listed', () => {
    const ok = verdant(['check', ...flags(), '--user', 'verdant_ro'], { env: { PGPASSWORD: RO_PW } });
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toMatch(/usage stats\s+all readable/);
    pg.sql(db, 'REVOKE SELECT ON pg_catalog.pg_stats FROM PUBLIC;');
    try {
      const r = verdant(['check', ...flags(), '--user', 'verdant_ro'], { env: { PGPASSWORD: RO_PW } });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toMatch(/usage stats\s+denied: column statistics/);
      noSecrets(r.all);
    } finally { pg.sql(db, 'GRANT SELECT ON pg_catalog.pg_stats TO PUBLIC;'); }
  });

  it('check: CREATE for PUBLIC on schema public is named with the REVOKE that removes it', () => {
    pg.sql(db, 'GRANT CREATE ON SCHEMA public TO PUBLIC;');
    try {
      const r = verdant(['check', ...flags(), '--user', 'verdant_ro'], { env: { PGPASSWORD: RO_PW } });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toMatch(/write access\s+CREATE on schema public/);
      expect(r.stdout).toMatch(/warning: every role \(PUBLIC\) can create objects in schema public .*REVOKE CREATE ON SCHEMA public FROM PUBLIC/);
    } finally { pg.sql(db, 'REVOKE CREATE ON SCHEMA public FROM PUBLIC;'); }
  });

  it('check: the superuser gets the write warning', () => {
    const r = verdant(['check', ...flags(), '--user', 'postgres'], { env: { PGPASSWORD: SU_PW } });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/superuser\s+yes/);
    expect(r.all).toMatch(/warning: this role can modify data; verdant only reads, but a read-only role is recommended/);
    expect(r.stdout).toMatch(/catalog reads\s+all readable/);
  });

  it('check over require reports an unverified certificate with a warning', () => {
    const r = verdant(['check', '--host', '127.0.0.1', '--port', String(pg.port), '--dbname', db, '--user', 'verdant_ro', '--sslmode', 'require'], { env: { PGPASSWORD: RO_PW } });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/TLS\s+TLSv1\.[23] .*certificate not verified \(sslmode=require\)/);
    expect(r.all).toMatch(/warning: the server certificate was not verified/);
    noSecrets(r.all);
  });
});
