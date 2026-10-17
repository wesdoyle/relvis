import { defineCommand } from 'citty';
import { connectionForChild, postgresOptions, resolveConnection, type ResolvedConnection } from '@verdant/core';
import { guarded, CliError } from '../io.ts';
import { explorerDir, nuxtBin } from '../explorer.ts';
import { runChild } from '../proc.ts';
import { absoluteCaPath, connectionArgs, connectionFailure, connectionFromArgs, connectionRequested, printNotice } from '../connection.ts';

/**
 * The server's environment. Every resolved connection field goes in NUXT_DATABASE_CONNECTION (JSON, no password) and
 * the password in PGPASSWORD; nothing goes on a child's command line, which other users can read from the process
 * list. Connection URLs (which may embed a password) are removed so the server cannot fall back to them.
 */
export function serverEnv(r: ResolvedConnection, port: string, base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  delete env['DATABASE_URL']; delete env['NUXT_DATABASE_URL']; delete env['PGPASSWORD'];
  const conn = connectionForChild(r);
  // The server runs in the explorer's directory, so a relative CA path would point elsewhere.
  if (conn.sslrootcert) conn.sslrootcert = absoluteCaPath(conn.sslrootcert);
  if (r.password !== undefined) env['PGPASSWORD'] = r.password;
  // The production server binds to localhost unless HOST says otherwise (Nitro's default is every interface).
  return { ...env, NUXT_PUBLIC_MODE: 'live', NUXT_DATABASE_CONNECTION: JSON.stringify(conn), PORT: port, HOST: base['HOST'] ?? 'localhost', VERDANT_SINGLE_BUNDLE: '' };
}

export default defineCommand({
  meta: { name: 'serve', description: 'Run the explorer against a live database' },
  args: {
    ...connectionArgs('db-port'),
    port: { type: 'string', default: '3000', description: 'Port to listen on' },
    prod: { type: 'boolean', default: false, description: 'Build once and run the production server instead of nuxt dev' },
  },
  run: guarded(async (args: Record<string, unknown>) => {
    const port = String(args['port']);
    if (!connectionRequested(args, process.env)) throw new CliError('provide --url (or DATABASE_URL) or connection flags such as --host (or PG* variables)');
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new CliError(`invalid --port: ${port}`);
    const conn = await connectionFromArgs(args, process.env, 'db-port');
    let resolved: ResolvedConnection;
    try {
      resolved = resolveConnection(conn, process.env);
      // Builds the driver options once (reading the CA file), so a missing or unreadable --sslrootcert fails now, not on the first request.
      postgresOptions(resolved);
    } catch (e) { throw connectionFailure(e); }
    for (const n of resolved.notices) printNotice(n);
    const dir = explorerDir(); const nuxt = nuxtBin(dir);
    const env = serverEnv(resolved, port, process.env);
    if (args['prod']) {
      const b = await runChild(process.execPath, [nuxt, 'build'], { cwd: dir, env });
      // Ctrl-C during the build is an interruption, not a build failure.
      if (b.interrupted) throw new CliError('interrupted', b.code);
      if (b.code !== 0) throw new CliError('nuxt build failed', 1);
    }
    const r = args['prod']
      ? await runChild(process.execPath, ['.output/server/index.mjs'], { cwd: dir, env })
      : await runChild(process.execPath, [nuxt, 'dev', '--port', port], { cwd: dir, env });
    // Ctrl-C is the normal way to stop the server; the exit status still reports it (130).
    process.exitCode = r.code;
  }),
});
