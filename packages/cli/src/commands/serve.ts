import { defineCommand } from 'citty';
import { guarded, CliError } from '../io.ts';
import { explorerDir, nuxtBin } from '../explorer.ts';
import { runChild } from '../proc.ts';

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
    if (args.prod) {
      const b = await runChild(process.execPath, [nuxt, 'build'], { cwd: dir, env });
      // Ctrl-C during the build is an interruption, not a build failure.
      if (b.interrupted) throw new CliError('interrupted', b.code);
      if (b.code !== 0) throw new CliError('nuxt build failed', 1);
    }
    const r = args.prod
      ? await runChild(process.execPath, ['.output/server/index.mjs'], { cwd: dir, env })
      : await runChild(process.execPath, [nuxt, 'dev', '--port', args.port], { cwd: dir, env });
    // Ctrl-C is the normal way to stop the server; the exit status still reports it (130).
    process.exitCode = r.code;
  }),
});
