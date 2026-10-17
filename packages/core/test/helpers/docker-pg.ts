import { execFileSync, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

export const DEFAULT_IMAGE = 'postgres:16-alpine';

export interface ContainerOptions {
  /** Docker image (default postgres:16-alpine). */
  image?: string | undefined;
  /** Extra `docker run` arguments placed before the image (e.g. --network). */
  runArgs?: string[];
  /** Arguments passed to the postgres server (e.g. ['-c', 'wal_level=replica']). */
  serverArgs?: string[];
}

/** A running postgres container. Each test gets its own database in it, so tests stay isolated. */
export interface PgServer {
  /**
   * Creates a database, loads each source into it with psql, and returns its connection URL. A source is a path to
   * an existing SQL file or, otherwise, SQL text.
   */
  database(sources: string[], name?: string): string;
  stop(): void;
}

export interface Container { id: string; port: number; psql(db: string, input: Buffer | string, what: string): void; stop(): void }

export async function waitReady(id: string): Promise<boolean> {
  const ready = () => spawnSync('docker', ['exec', id, 'pg_isready', '-U', 'postgres'], { stdio: 'ignore' }).status === 0;
  // The image's init server restarts once, so require two consecutive successes.
  for (let i = 0; i < 120; i++) {
    if (ready()) { await sleep(500); if (ready()) return true; } else await sleep(500);
  }
  return false;
}

export async function startContainer(opts: ContainerOptions = {}): Promise<Container> {
  const port = await freePort();
  const id = execFileSync('docker', ['run', '-d', '--rm', '-e', 'POSTGRES_PASSWORD=pw', '-p', `127.0.0.1:${port}:5432`,
    ...(opts.runArgs ?? []), opts.image ?? DEFAULT_IMAGE, ...(opts.serverArgs ?? [])]).toString().trim();
  // -v: the image declares a data VOLUME; without it every test container leaves an anonymous volume behind.
  const stop = () => { spawnSync('docker', ['rm', '-fv', id], { stdio: 'ignore' }); };
  try {
    if (!(await waitReady(id))) throw new Error('postgres container did not become ready in time');
  } catch (e) { stop(); throw e; }
  const psql = (db: string, input: Buffer | string, what: string) => {
    const r = spawnSync('docker', ['exec', '-i', id, 'psql', '-v', 'ON_ERROR_STOP=1', '-q', '-U', 'postgres', '-d', db], { input });
    if (r.status !== 0) throw new Error(`psql failed for ${what}: ${r.stderr}`);
  };
  return { id, port, psql, stop };
}

function databaseFactory(c: Container): PgServer['database'] {
  let n = 0;
  return (sources, name = `t${++n}`) => {
    if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`unsupported database name ${name}`);
    c.psql('postgres', `CREATE DATABASE ${name};`, `CREATE DATABASE ${name}`);
    // psql reads the script from stdin either way, so SQL text needs no temp file.
    for (const s of sources) {
      if (existsSync(s)) c.psql(name, readFileSync(s), s);
      else c.psql(name, s, s.trim().slice(0, 60));
    }
    return `postgres://postgres:pw@127.0.0.1:${c.port}/${name}`;
  };
}

export async function startPostgres(opts: ContainerOptions = {}): Promise<PgServer> {
  const c = await startContainer(opts);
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
  const dir = mkdtempSync(join(tmpdir(), 'verdant-tls-'));
  const ca = (name: string) => openssl(dir, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${name}.key`, '-out', `${name}.crt`, '-days', '2',
    '-subj', `/CN=verdant test ${name}`, '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign']);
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
export function usePostgres(opts: { image?: string } = {}): PgServer {
  let server: PgServer | null = null;
  beforeAll(async () => { server = await startPostgres(opts); }, 120_000);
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

/**
 * A primary and a hot standby streaming from it (pg_basebackup -R into a second container on a private Docker
 * network). `database` creates and loads on the primary and waits until the standby has replayed it; the returned
 * URL points at the standby, which is read-only and reports pg_is_in_recovery() = true.
 */
export interface ReplicaPgServer {
  database(sources: string[], name?: string): Promise<{ primary: string; standby: string }>;
  stop(): void;
}

export async function startReplica(opts: { image?: string } = {}): Promise<ReplicaPgServer> {
  const network = `verdant-repl-${process.pid}-${Date.now()}`;
  execFileSync('docker', ['network', 'create', network], { stdio: 'ignore' });
  const primaryName = `${network}-primary`;
  let primary: Container | null = null; let standby: Container | null = null;
  const stop = () => {
    standby?.stop(); primary?.stop();
    spawnSync('docker', ['network', 'rm', network], { stdio: 'ignore' });
  };
  try {
    primary = await startContainer({ image: opts.image, runArgs: ['--network', network, '--name', primaryName] });
    // initdb only allows replication connections from localhost; the standby connects over the Docker network.
    const r = spawnSync('docker', ['exec', primary.id, 'sh', '-c', 'echo "host replication all all scram-sha-256" >> /var/lib/postgresql/data/pg_hba.conf'], { stdio: 'ignore' });
    if (r.status !== 0) throw new Error('could not allow replication connections on the primary');
    primary.psql('postgres', 'SELECT pg_reload_conf();', 'reload');
    const data = '/var/lib/postgresql/data';
    // Runs as the postgres user so pg_basebackup's files are owned correctly and the entrypoint skips initdb.
    standby = await startContainer({
      image: opts.image,
      runArgs: ['--network', network, '--user', 'postgres', '-e', 'PGPASSWORD=pw', '--entrypoint', 'sh'],
      serverArgs: ['-c', `rm -rf ${data}/* && pg_basebackup -h ${primaryName} -U postgres -D ${data} -R -X stream && chmod 700 ${data} && exec docker-entrypoint.sh postgres`],
    });
  } catch (e) { stop(); throw e; }
  const p = primary; const s = standby;
  let n = 0;
  return {
    async database(sources, name = `r${++n}`) {
      const primaryUrl = databaseFactory(p)(sources, name);
      // Replay is asynchronous: wait until the standby can see the database and the last load.
      p.psql('postgres', 'CHECKPOINT;', 'checkpoint');
      const lsn = spawnSync('docker', ['exec', p.id, 'psql', '-U', 'postgres', '-tAc', 'select pg_current_wal_lsn()'], { encoding: 'utf8' }).stdout.trim();
      for (let i = 0; i < 120; i++) {
        const out = spawnSync('docker', ['exec', s.id, 'psql', '-U', 'postgres', '-tAc', `select pg_last_wal_replay_lsn() >= '${lsn}'::pg_lsn`], { encoding: 'utf8' }).stdout.trim();
        if (out === 't') return { primary: primaryUrl, standby: `postgres://postgres:pw@127.0.0.1:${s.port}/${name}` };
        await sleep(250);
      }
      throw new Error('standby did not replay the primary in time');
    },
    stop,
  };
}
