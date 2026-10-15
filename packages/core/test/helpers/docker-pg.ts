import { execFileSync, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { readFileSync } from 'node:fs';

export function dockerAvailable(): boolean {
  return spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0;
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => { const s = createServer(); s.listen(0, () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });
}

export async function withPostgres(sqlFiles: string[], fn: (url: string) => Promise<void>): Promise<void> {
  const port = await freePort();
  const id = execFileSync('docker', ['run', '-d', '--rm', '-e', 'POSTGRES_PASSWORD=pw', '-p', `${port}:5432`, 'postgres:16-alpine']).toString().trim();
  const url = `postgres://postgres:pw@127.0.0.1:${port}/postgres`;
  try {
    for (let i = 0; i < 60; i++) {
      if (spawnSync('docker', ['exec', id, 'pg_isready', '-U', 'postgres'], { stdio: 'ignore' }).status === 0) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    for (const f of sqlFiles) {
      const r = spawnSync('docker', ['exec', '-i', id, 'psql', '-v', 'ON_ERROR_STOP=1', '-q', '-U', 'postgres'], { input: readFileSync(f) });
      if (r.status !== 0) throw new Error(`psql failed for ${f}: ${r.stderr}`);
    }
    await fn(url);
  } finally {
    spawnSync('docker', ['rm', '-f', id], { stdio: 'ignore' });
  }
}
