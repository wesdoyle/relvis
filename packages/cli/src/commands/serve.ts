import { defineCommand } from 'citty';
import { spawn, type ChildProcess } from 'node:child_process';
import { guarded, CliError } from '../io.ts';
import { explorerDir, nuxtBin } from '../explorer.ts';

/** Runs a child to completion; Ctrl-C / SIGTERM are passed on to it, and its exit status is returned. */
function runChild(cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }): Promise<number> {
  return new Promise((resolve, reject) => {
    const child: ChildProcess = spawn(cmd, args, { ...opts, stdio: 'inherit' });
    const forward = (sig: NodeJS.Signals) => () => { child.kill(sig); };
    const onInt = forward('SIGINT'); const onTerm = forward('SIGTERM');
    process.on('SIGINT', onInt); process.on('SIGTERM', onTerm);
    const done = () => { process.off('SIGINT', onInt); process.off('SIGTERM', onTerm); };
    child.on('error', (e) => { done(); reject(e); });
    child.on('exit', (code, signal) => { done(); resolve(code ?? (signal ? 128 + (signal === 'SIGINT' ? 2 : 15) : 1)); });
  });
}

export default defineCommand({
  meta: { name: 'serve', description: 'Run the explorer against a live database' },
  args: {
    url: { type: 'string', description: 'PostgreSQL connection URL (default: $DATABASE_URL)' },
    port: { type: 'string', default: '3000', description: 'Port to listen on' },
    prod: { type: 'boolean', default: false, description: 'Build once and run the production server instead of nuxt dev' },
  },
  run: guarded(async (args: { url?: string; port: string; prod: boolean }) => {
    const url = args.url ?? process.env['DATABASE_URL'];
    if (!url) throw new CliError('provide --url or set DATABASE_URL');
    if (!/^\d+$/.test(args.port) || Number(args.port) < 1 || Number(args.port) > 65535) throw new CliError(`invalid --port: ${args.port}`);
    const dir = explorerDir(); const nuxt = nuxtBin(dir);
    // The connection URL reaches the server through its environment only, never a child's command line, which
    // other users can read from the process list.
    // The production server binds to localhost unless HOST says otherwise (Nitro's default is every interface).
    const env = { ...process.env, NUXT_PUBLIC_MODE: 'live', NUXT_DATABASE_URL: url, PORT: args.port, HOST: process.env['HOST'] ?? 'localhost', FLOWERD_SINGLE_BUNDLE: '' };
    let code: number;
    if (!args.prod) code = await runChild(process.execPath, [nuxt, 'dev', '--port', args.port], { cwd: dir, env });
    else {
      if (await runChild(process.execPath, [nuxt, 'build'], { cwd: dir, env }) !== 0) throw new CliError('nuxt build failed', 1);
      code = await runChild(process.execPath, ['.output/server/index.mjs'], { cwd: dir, env });
    }
    process.exitCode = code;
  }),
});
