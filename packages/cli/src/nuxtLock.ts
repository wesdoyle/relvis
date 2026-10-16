import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A Nuxt build holding the explorer's build lock. Nuxt guards concurrent builds of one output with
 * `node_modules/.cache/nuxt/output-<hash>.lock`, and writes `<buildDir>/nuxt.lock` for both builds and dev servers; each
 * is a JSON record with the holder's pid, command, start time and working directory. Only build locks block a build: a
 * production build moves its build directory away from `.nuxt` when that exists, so a dev server's lock there never
 * stops `nuxt generate`. Detecting a live build lock lets the CLI say what is wrong instead of a generic failure.
 */
export interface NuxtLock { pid: number; cwd: string }
// Nuxt treats a lock older than a day as stale.
const MAX_AGE_MS = 86_400_000;
const BUILD_COMMANDS = new Set(['build', 'generate']);

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}
/** A live lock at `path`; `anyCommand` accepts a record without a build command (output locks are build-only). */
function read(path: string, anyCommand: boolean): NuxtLock | null {
  try {
    const o = JSON.parse(readFileSync(path, 'utf8')) as { pid?: unknown; startedAt?: unknown; cwd?: unknown; command?: unknown };
    if (typeof o.pid !== 'number' || !Number.isInteger(o.pid) || o.pid <= 0 || o.pid === process.pid) return null;
    if (typeof o.startedAt !== 'number' || Date.now() - o.startedAt > MAX_AGE_MS) return null;
    if (!anyCommand && !(typeof o.command === 'string' && BUILD_COMMANDS.has(o.command))) return null;
    return alive(o.pid) ? { pid: o.pid, cwd: typeof o.cwd === 'string' ? o.cwd : '' } : null;
  } catch { return null; }
}

/** Nuxt's own opt-outs: with either set, Nuxt does not lock, so neither does this check. */
function lockingDisabled(env: NodeJS.ProcessEnv): boolean {
  const ignore = env['NUXT_IGNORE_LOCK']; const lock = env['NUXT_LOCK'];
  return (!!ignore && ignore !== '0' && ignore !== 'false') || lock === '0' || lock === 'false';
}

/** The live build lock on the explorer, if another Nuxt build holds one. */
export function activeNuxtLock(explorer: string, env: NodeJS.ProcessEnv = process.env): NuxtLock | null {
  if (lockingDisabled(env)) return null;
  const cache = join(explorer, 'node_modules', '.cache', 'nuxt');
  const outputLocks: string[] = [];
  try { for (const f of readdirSync(cache)) if (/^output-.*\.lock$/.test(f)) outputLocks.push(join(cache, f)); } catch { /* no cache directory */ }
  for (const p of outputLocks) { const l = read(p, true); if (l) return l; }
  for (const p of [join(explorer, '.nuxt', 'nuxt.lock'), join(cache, '.nuxt', 'nuxt.lock')]) { const l = read(p, false); if (l) return l; }
  return null;
}

export const lockMessage = (explorer: string, lock: NuxtLock) =>
  `another flowerd/nuxt build is running in ${lock.cwd || explorer}; wait for it and retry`;
