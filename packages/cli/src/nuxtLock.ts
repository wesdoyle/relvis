import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A Nuxt build or dev server holding the explorer's lock. Nuxt writes `<buildDir>/nuxt.lock` (the build directory is
 * `.nuxt`) and, for builds, `node_modules/.cache/nuxt/output-<hash>.lock`, each a JSON record with the holder's pid,
 * start time and working directory; a second build refuses to start while the holder is alive. Detecting it here lets
 * the CLI say what is wrong instead of reporting a generic build failure.
 */
export interface NuxtLock { pid: number; cwd: string }
// Nuxt treats a lock older than a day as stale.
const MAX_AGE_MS = 86_400_000;

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}
function read(path: string): NuxtLock | null {
  try {
    const o = JSON.parse(readFileSync(path, 'utf8')) as { pid?: unknown; startedAt?: unknown; cwd?: unknown };
    if (typeof o.pid !== 'number' || !Number.isInteger(o.pid) || o.pid <= 0 || o.pid === process.pid) return null;
    if (typeof o.startedAt !== 'number' || Date.now() - o.startedAt > MAX_AGE_MS) return null;
    return alive(o.pid) ? { pid: o.pid, cwd: typeof o.cwd === 'string' ? o.cwd : '' } : null;
  } catch { return null; }
}

/** The live lock on the explorer's build, if another Nuxt process holds one. */
export function activeNuxtLock(explorer: string): NuxtLock | null {
  const paths = [join(explorer, '.nuxt', 'nuxt.lock')];
  const cache = join(explorer, 'node_modules', '.cache', 'nuxt');
  try { for (const f of readdirSync(cache)) if (/^output-.*\.lock$/.test(f)) paths.push(join(cache, f)); } catch { /* no cache directory */ }
  for (const p of paths) { const l = read(p); if (l) return l; }
  return null;
}

export const lockMessage = (explorer: string, lock: NuxtLock) =>
  `another flowerd/nuxt build is running in ${lock.cwd || explorer}; wait for it and retry`;
