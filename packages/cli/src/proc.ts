import { spawn } from 'node:child_process';
import { constants } from 'node:os';

export interface ChildResult { code: number; interrupted: boolean }

/**
 * Runs a child to completion with inherited stdio (or `stdout: 'stderr'` to keep our stdout clean). SIGINT/SIGTERM
 * received by this process are passed on to the child, which is always waited for, so Ctrl-C never leaves it running.
 * `code` follows the shell convention: the child's exit code, or 128 + the signal number if a signal ended it (or
 * this process was interrupted).
 */
export function runChild(cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; stdout?: 'inherit' | 'stderr' }): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env, stdio: ['inherit', opts.stdout === 'stderr' ? 2 : 'inherit', 'inherit'] });
    let received: NodeJS.Signals | null = null;
    const forward = (sig: NodeJS.Signals) => () => { received ??= sig; child.kill(sig); };
    const onInt = forward('SIGINT'); const onTerm = forward('SIGTERM');
    process.on('SIGINT', onInt); process.on('SIGTERM', onTerm);
    const done = () => { process.off('SIGINT', onInt); process.off('SIGTERM', onTerm); };
    child.on('error', (e) => { done(); reject(e); });
    child.on('exit', (code, signal) => {
      done();
      const sig = received ?? signal;
      const bySignal = sig ? 128 + (constants.signals[sig] ?? 0) : null;
      resolve({ code: received ? bySignal! : (code ?? bySignal ?? 1), interrupted: received !== null });
    });
  });
}
