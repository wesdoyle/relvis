import { execFileSync, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll } from 'vitest';

export function dockerAvailable(): boolean {
  return spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0;
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => { const s = createServer(); s.listen(0, () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A running postgres:16-alpine container. Each test gets its own database in it, so tests stay isolated. */
export interface PgServer {
  /** Creates a database, loads the SQL files into it with psql, and returns its connection URL. */
  database(sqlFiles: string[], name?: string): string;
  stop(): void;
}

interface Container { id: string; port: number; psql(db: string, input: Buffer | string, what: string): void; stop(): void }

async function startContainer(): Promise<Container> {
  const port = await freePort();
  const id = execFileSync('docker', ['run', '-d', '--rm', '-e', 'POSTGRES_PASSWORD=pw', '-p', `127.0.0.1:${port}:5432`, 'postgres:16-alpine']).toString().trim();
  // -v: the image declares a data VOLUME; without it every test container leaves an anonymous volume behind.
  const stop = () => { spawnSync('docker', ['rm', '-fv', id], { stdio: 'ignore' }); };
  try {
    const ready = () => spawnSync('docker', ['exec', id, 'pg_isready', '-U', 'postgres'], { stdio: 'ignore' }).status === 0;
    let up = false;
    // The image's init server restarts once, so require two consecutive successes.
    for (let i = 0; i < 120 && !up; i++) {
      if (ready()) { await sleep(500); up = ready(); } else await sleep(500);
    }
    if (!up) throw new Error('postgres container did not become ready in time');
  } catch (e) { stop(); throw e; }
  const psql = (db: string, input: Buffer | string, what: string) => {
    const r = spawnSync('docker', ['exec', '-i', id, 'psql', '-v', 'ON_ERROR_STOP=1', '-q', '-U', 'postgres', '-d', db], { input });
    if (r.status !== 0) throw new Error(`psql failed for ${what}: ${r.stderr}`);
  };
  return { id, port, psql, stop };
}

function databaseFactory(c: Container): PgServer['database'] {
  let n = 0;
  return (sqlFiles, name = `t${++n}`) => {
    if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`unsupported database name ${name}`);
    c.psql('postgres', `CREATE DATABASE ${name};`, `CREATE DATABASE ${name}`);
    for (const f of sqlFiles) c.psql(name, readFileSync(f), f);
    return `postgres://postgres:pw@127.0.0.1:${c.port}/${name}`;
  };
}

export async function startPostgres(): Promise<PgServer> {
  const c = await startContainer();
  return { database: databaseFactory(c), stop: c.stop };
}

/**
 * A postgres:16-alpine container that only accepts TLS over TCP (`hostssl` in pg_hba.conf; the superuser is
 * `postgres` / `pw`). The server certificate is signed by a throwaway CA and names `localhost` only, so verify-full
 * succeeds for host `localhost` and fails for `127.0.0.1`. `wrongCaFile` is an unrelated CA.
 */
export interface TlsPgServer extends PgServer {
  port: number;
  caFile: string;
  wrongCaFile: string;
  /** Runs SQL as the superuser in a database. */
  sql(db: string, sql: string): void;
}

function openssl(dir: string, args: string[]): void {
  const r = spawnSync('openssl', args, { cwd: dir, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`openssl ${args[0]} failed: ${r.stderr}`);
}

/** Throwaway CA + server certificate (SAN DNS:localhost) and an unrelated CA, written to a temp directory. */
export function makeTestCertificates(): { dir: string; caFile: string; wrongCaFile: string; cert: string; key: string } {
  const dir = mkdtempSync(join(tmpdir(), 'flowerd-tls-'));
  const ca = (name: string) => openssl(dir, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${name}.key`, '-out', `${name}.crt`, '-days', '2',
    '-subj', `/CN=flowerd test ${name}`, '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign']);
  ca('ca'); ca('wrong-ca');
  openssl(dir, ['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.csr', '-subj', '/CN=localhost']);
  writeFileSync(join(dir, 'ext.cnf'), 'subjectAltName=DNS:localhost\nbasicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n');
  openssl(dir, ['x509', '-req', '-in', 'server.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'server.crt', '-days', '2', '-extfile', 'ext.cnf']);
  return { dir, caFile: join(dir, 'ca.crt'), wrongCaFile: join(dir, 'wrong-ca.crt'), cert: readFileSync(join(dir, 'server.crt'), 'utf8'), key: readFileSync(join(dir, 'server.key'), 'utf8') };
}

export async function startTlsPostgres(): Promise<TlsPgServer> {
  const certs = makeTestCertificates();
  const c = await startContainer();
  const stop = () => { c.stop(); rmSync(certs.dir, { recursive: true, force: true }); };
  try {
    const sh = (script: string, input: string) => {
      const r = spawnSync('docker', ['exec', '-i', c.id, 'sh', '-c', script], { input });
      if (r.status !== 0) throw new Error(`container setup failed: ${r.stderr}`);
    };
    const data = '/var/lib/postgresql/data';
    sh(`cat > ${data}/server.crt`, certs.cert);
    sh(`cat > ${data}/server.key && chown postgres:postgres ${data}/server.crt ${data}/server.key && chmod 600 ${data}/server.key`, certs.key);
    // Local socket for psql inside the container; TCP only over TLS.
    sh(`cat > ${data}/pg_hba.conf`, 'local all all trust\nhostssl all all all scram-sha-256\n');
    c.psql('postgres', 'ALTER SYSTEM SET ssl = on;', 'enable ssl');
    c.psql('postgres', 'SELECT pg_reload_conf();', 'reload');
    let on = false;
    for (let i = 0; i < 40 && !on; i++) {
      const r = spawnSync('docker', ['exec', c.id, 'psql', '-U', 'postgres', '-tAc', 'show ssl'], { encoding: 'utf8' });
      on = r.stdout.trim() === 'on';
      if (!on) await sleep(250);
    }
    if (!on) throw new Error('ssl did not turn on');
  } catch (e) { stop(); throw e; }
  return {
    port: c.port, caFile: certs.caFile, wrongCaFile: certs.wrongCaFile,
    database: databaseFactory(c),
    sql: (db, sql) => c.psql(db, sql, sql.slice(0, 60)),
    stop,
  };
}

/**
 * One container for the whole test file (started before its first test, removed after its last), instead of one per
 * test. Call inside the describe block, so a skipped suite starts nothing.
 */
export function usePostgres(): PgServer {
  let server: PgServer | null = null;
  beforeAll(async () => { server = await startPostgres(); }, 120_000);
  afterAll(() => { server?.stop(); });
  const live = () => { if (!server) throw new Error('postgres container is not running'); return server; };
  return { database: (files, name) => live().database(files, name), stop: () => live().stop() };
}

/** Like usePostgres, for the TLS-only container. */
export function useTlsPostgres(): TlsPgServer {
  let server: TlsPgServer | null = null;
  beforeAll(async () => { server = await startTlsPostgres(); }, 120_000);
  afterAll(() => { server?.stop(); });
  const live = () => { if (!server) throw new Error('postgres container is not running'); return server; };
  return {
    get port() { return live().port; }, get caFile() { return live().caFile; }, get wrongCaFile() { return live().wrongCaFile; },
    database: (files, name) => live().database(files, name), sql: (db, sql) => live().sql(db, sql), stop: () => live().stop(),
  };
}
