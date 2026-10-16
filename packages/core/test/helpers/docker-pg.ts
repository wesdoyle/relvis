import { execFileSync, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { readFileSync } from 'node:fs';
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

export async function startPostgres(): Promise<PgServer> {
  const port = await freePort();
  const id = execFileSync('docker', ['run', '-d', '--rm', '-e', 'POSTGRES_PASSWORD=pw', '-p', `127.0.0.1:${port}:5432`, 'postgres:16-alpine']).toString().trim();
  const stop = () => { spawnSync('docker', ['rm', '-f', id], { stdio: 'ignore' }); };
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
  let n = 0;
  return {
    database(sqlFiles, name = `t${++n}`) {
      if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`unsupported database name ${name}`);
      psql('postgres', `CREATE DATABASE ${name};`, `CREATE DATABASE ${name}`);
      for (const f of sqlFiles) psql(name, readFileSync(f), f);
      return `postgres://postgres:pw@127.0.0.1:${port}/${name}`;
    },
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
