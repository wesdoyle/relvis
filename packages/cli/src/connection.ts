// Connection flags shared by extract, serve and check. There is deliberately no --password flag: command lines are
// visible to other users in the process list, so the password comes from PGPASSWORD, ~/.pgpass, the connection
// string, an interactive prompt, or stdin.
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { ConnectionConfigError, LiveExtractError, parseConnectionString, type ConnectionOptions, type SslMode } from '@verdant/core';
import { CliError, maskCredentials } from './io.ts';

const SSL_MODES: SslMode[] = ['disable', 'prefer', 'require', 'verify-ca', 'verify-full'];

/** citty argument definitions. `portFlag` is `port` for extract/check and `db-port` for serve (whose --port is the HTTP port). */
export function connectionArgs(portFlag: 'port' | 'db-port') {
  return {
    url: { type: 'string', description: 'Connection string: postgres://…, jdbc:postgresql://… or libpq key=value (default: $DATABASE_URL)' },
    host: { type: 'string', description: 'Database host (default: $PGHOST or localhost)' },
    [portFlag]: { type: 'string', description: 'Database port (default: $PGPORT or 5432)' },
    dbname: { type: 'string', description: 'Database name (default: $PGDATABASE or the user name)' },
    user: { type: 'string', description: 'Database user (default: $PGUSER or your login name)' },
    sslmode: { type: 'string', description: 'disable | prefer | require | verify-ca | verify-full (default: prefer locally, verify-full with --sslrootcert, else require)' },
    sslrootcert: { type: 'string', description: 'PEM CA bundle for verifying the server certificate (e.g. the AWS RDS global bundle)' },
    'connect-timeout': { type: 'string', description: 'Seconds to wait for the connection (default 10)' },
    'statement-timeout': { type: 'string', description: 'Seconds any one catalog query may run (default 60)' },
    'password-prompt': { type: 'boolean', description: 'Ask for the password (interactive terminal, no echo)' },
    'password-stdin': { type: 'boolean', description: 'Read the password from the first line of stdin' },
  } as const;
}

const CONNECTION_FLAGS = ['url', 'host', 'port', 'db-port', 'dbname', 'user', 'sslmode', 'sslrootcert', 'connect-timeout', 'statement-timeout', 'password-prompt', 'password-stdin'];

/** True when any connection flag was given (DATABASE_URL and PG* variables are not flags). */
export function hasConnectionFlags(args: Record<string, unknown>): boolean {
  return CONNECTION_FLAGS.some((k) => args[k] !== undefined && args[k] !== false);
}

/** True when the flags or the environment name a database to connect to. */
export function connectionRequested(args: Record<string, unknown>, env: NodeJS.ProcessEnv): boolean {
  return hasConnectionFlags(args) || !!env['DATABASE_URL'] || !!env['PGHOST'] || !!env['PGDATABASE'];
}

function integer(v: unknown, flag: string, min: number, max: number): number | undefined {
  if (v === undefined) return undefined;
  const s = String(v);
  const n = Number(s);
  if (!/^\d+$/.test(s) || n < min || n > max) throw new CliError(`invalid --${flag}: must be an integer between ${min} and ${max}`);
  return n;
}

const expandHome = (p: string) => (p === '~' ? homedir() : p.startsWith('~/') ? resolve(homedir(), p.slice(2)) : p);

/** Absolute path for a CA bundle given on the command line or in a connection string (`system` passes through). */
export function absoluteCaPath(p: string): string {
  return p === 'system' ? p : resolve(expandHome(p));
}

/** citty keeps flags no command declares, so a --password given anyway is caught here rather than passed along. */
export function rejectPasswordFlag(args: Record<string, unknown>): void {
  if (args['password'] !== undefined) {
    throw new CliError('there is no --password flag (command lines are visible to other users): use PGPASSWORD, ~/.pgpass, the connection string, --password-prompt or --password-stdin');
  }
}

/** Connection options from the flags (and DATABASE_URL when --url is absent), reading the password if asked to. */
export async function connectionFromArgs(args: Record<string, unknown>, env: NodeJS.ProcessEnv, portFlag: 'port' | 'db-port'): Promise<ConnectionOptions> {
  rejectPasswordFlag(args);
  if (args['password-prompt'] && args['password-stdin']) throw new CliError('use only one of --password-prompt and --password-stdin');
  const o: ConnectionOptions = {};
  // A repeated flag arrives as an array; the last one wins, as in most CLIs.
  const value = (k: string) => (Array.isArray(args[k]) ? (args[k] as unknown[]).at(-1) : args[k]);
  const str = (k: string) => (value(k) === undefined ? undefined : String(value(k)));
  const url = str('url') ?? env['DATABASE_URL'];
  if (url) o.url = url;
  if (str('url') !== undefined) {
    let hasPassword = false;
    try { hasPassword = !!parseConnectionString(str('url')!).fields.password; }
    catch (e) { if (e instanceof ConnectionConfigError) throw new CliError(e.message); throw e; }
    if (hasPassword) printNotice('--url contains a password, which other local users can see in the process list; prefer PGPASSWORD or ~/.pgpass.');
  }
  const host = str('host'); if (host) o.host = host;
  const port = integer(value(portFlag), portFlag, 1, 65535); if (port !== undefined) o.port = port;
  const dbname = str('dbname'); if (dbname) o.database = dbname;
  const user = str('user'); if (user) o.user = user;
  const ssl = str('sslmode');
  if (ssl !== undefined) {
    if (!(SSL_MODES as string[]).includes(ssl)) throw new CliError(`invalid --sslmode: expected one of ${SSL_MODES.join(', ')}`);
    o.sslmode = ssl as SslMode;
  }
  const ca = str('sslrootcert'); if (ca) o.sslrootcert = absoluteCaPath(ca);
  const ct = integer(value('connect-timeout'), 'connect-timeout', 1, 3600); if (ct !== undefined) o.connectTimeoutSeconds = ct;
  const st = integer(value('statement-timeout'), 'statement-timeout', 1, 86400); if (st !== undefined) o.statementTimeoutSeconds = st;
  if (args['password-stdin']) o.password = await readPasswordLine();
  else if (args['password-prompt']) {
    // An empty entry means no password: PGPASSWORD or ~/.pgpass still apply.
    const pw = await promptPassword();
    if (pw) o.password = pw;
  }
  return o;
}

/** The first line of stdin, without its line ending. */
async function readPasswordLine(): Promise<string> {
  let buf = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    buf += chunk as string;
    if (buf.includes('\n')) break;
  }
  process.stdin.pause();
  const line = buf.split(/\r?\n/)[0] ?? '';
  if (!line) throw new CliError('--password-stdin: stdin was empty');
  return line;
}

/** Reads a password from the terminal without echoing it. */
function promptPassword(): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) throw new CliError('--password-prompt needs an interactive terminal; use --password-stdin, PGPASSWORD or ~/.pgpass instead');
  process.stderr.write('Password: ');
  stdin.setRawMode(true); stdin.setEncoding('utf8'); stdin.resume();
  return new Promise((done, fail) => {
    let pw = '';
    const finish = () => { stdin.off('data', onData); stdin.setRawMode(false); stdin.pause(); process.stderr.write('\n'); };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') { finish(); done(pw); return; }
        if (ch === '\u0003') { finish(); fail(new CliError('interrupted', 130)); return; }
        if (ch === '\u007f' || ch === '\b') { pw = pw.slice(0, -1); continue; }
        pw += ch;
      }
    };
    stdin.on('data', onData);
  });
}

/** A CliError for a live-database failure: the sanitized message plus the hint, if any. */
export function connectionFailure(e: unknown): CliError {
  if (e instanceof LiveExtractError) return new CliError(e.hint ? `${e.message}\nhint: ${e.hint}` : e.message);
  if (e instanceof ConnectionConfigError) return new CliError(e.message);
  return new CliError(maskCredentials(String((e as Error)?.message ?? e)));
}

export const printNotice = (m: string) => { console.error(`notice: ${m}`); };
