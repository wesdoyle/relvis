// Connection settings for the live extractor (Node only; not part of @verdant/core/browser).
// Resolution follows libpq where it matters for hosted databases: explicit option, then the connection string, then
// PG* environment variables, then the password file, then defaults. The password is never enumerable on the resolved
// object, so it cannot leak through JSON.stringify, util.inspect or object spreads.
import { readFileSync, statSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { isIP } from 'node:net';
import { checkServerIdentity, type PeerCertificate } from 'node:tls';
import type { Options } from 'postgres';
import { maskCredentials } from '../../util/mask.ts';

export type SslMode = 'disable' | 'prefer' | 'require' | 'verify-ca' | 'verify-full';
const SSL_MODES: readonly SslMode[] = ['disable', 'prefer', 'require', 'verify-ca', 'verify-full'];

export interface ConnectionOptions {
  /** postgres://, postgresql://, jdbc:postgresql:// or a libpq "key=value" string. */
  url?: string;
  host?: string; port?: number; database?: string; user?: string; password?: string;
  sslmode?: SslMode;
  /** Path to a PEM CA bundle (for example the AWS RDS global bundle), or `system` for Node's default trust store. */
  sslrootcert?: string;
  connectTimeoutSeconds?: number;
  statementTimeoutSeconds?: number;
  applicationName?: string;
}

export interface ResolvedConnection {
  /** Host name, IP address, or a Unix socket directory (starts with `/`). */
  host: string;
  port: number;
  database: string;
  user: string;
  /** Non-enumerable. */
  readonly password: string | undefined;
  passwordSource: 'option' | 'url' | 'env' | 'pgpass' | null;
  sslmode: SslMode;
  /** CA bundle path; null means Node's default trust store (only relevant for verify-ca / verify-full). */
  sslrootcert: string | null;
  connectTimeoutSeconds: number;
  statementTimeoutSeconds: number;
  applicationName: string;
  /** Advisory messages for the user (insecure TLS default, ignored parameters, unsafe password file). */
  notices: string[];
}

/** A connection setting that cannot be used. Messages name the setting, never its value. */
export class ConnectionConfigError extends Error {
  override name = 'ConnectionConfigError';
}

type Fields = Omit<ConnectionOptions, 'url'>;

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const isSocket = (host: string) => host.startsWith('/');
const isLocal = (host: string) => LOCAL_HOSTS.has(host) || isSocket(host);

function parseSslmode(v: string, where: string): SslMode {
  if ((SSL_MODES as readonly string[]).includes(v)) return v as SslMode;
  if (v === 'allow') throw new ConnectionConfigError(`${where}: sslmode "allow" is not supported; use prefer or require`);
  throw new ConnectionConfigError(`${where}: invalid sslmode (expected one of ${SSL_MODES.join(', ')})`);
}

function parseInteger(v: string, what: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  const n = Number(v);
  if (!/^\d+$/.test(v.trim()) || !Number.isInteger(n) || n < min || n > max) throw new ConnectionConfigError(`invalid ${what}: must be an integer between ${min} and ${max}`);
  return n;
}
const parsePort = (v: string, where: string) => parseInteger(v, `port in ${where}`, 1, 65535);

/** A parsed connection string: its fields, unsupported parameter names, and advisory notes (key names only, never values). */
export interface ParsedConnection { fields: Fields; ignored: string[]; notes: string[] }

/** Applies one libpq-style keyword (shared by URL query strings and keyword strings). Returns false for unknown keys. */
function applyKeyword(f: Fields, side: { hostaddr?: string }, key: string, value: string, where: string): boolean {
  switch (key) {
    case 'host': f.host = value; return true;
    case 'hostaddr': side.hostaddr = value; return true;
    case 'port': f.port = parsePort(value, where); return true;
    case 'dbname': f.database = value; return true;
    case 'user': f.user = value; return true;
    case 'password': f.password = value; return true;
    case 'sslmode': f.sslmode = parseSslmode(value, where); return true;
    case 'sslrootcert': f.sslrootcert = value; return true;
    case 'connect_timeout': f.connectTimeoutSeconds = parseInteger(value, `connect_timeout in ${where}`, 1); return true;
    case 'application_name': f.applicationName = value; return true;
    default: return false;
  }
}

/** hostaddr is used only when host is absent (verdant connects to one address and verifies against host). */
function settleHostaddr(f: Fields, side: { hostaddr?: string }, notes: string[]): void {
  if (side.hostaddr === undefined) return;
  if (f.host !== undefined) notes.push('hostaddr is ignored because host is given');
  else f.host = side.hostaddr;
}

const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

/**
 * Query string pairs, decoded with decodeURIComponent only: unlike URLSearchParams, `+` stays a plus sign (a password
 * such as `a+b` must survive) and only %-sequences are decoded.
 */
function queryPairs(search: string): [string, string][] {
  const q = search.replace(/^\?/, '');
  if (!q) return [];
  return q.split('&').filter(Boolean).map((part) => {
    const eq = part.indexOf('=');
    return eq < 0 ? [decode(part), ''] : [decode(part.slice(0, eq)), decode(part.slice(eq + 1))];
  });
}

const AMBIGUOUS = 'the password appears to contain an unencoded / ? or #; percent-encode it (for example %2F, %3F, %23)';

/**
 * An unencoded `/`, `?` or `#` in the password ends the URL authority early, so the rest of the password would be read
 * as host, port, database or parameter names (and could then appear in messages). Detects an `@` after the authority
 * (in the path, in a query parameter before its `=`, or in a value when a host-with-path follows it) and any `#`: connection URLs have no fragment, so a `#` can
 * only be part of a password (otherwise everything after it would be silently dropped).
 */
function rejectAmbiguousAuthority(conn: string): void {
  const m = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*(.*)$/is.exec(conn);
  const rest = m?.[1] ?? '';
  const hashAt = rest.indexOf('#');
  const beforeHash = hashAt >= 0 ? rest.slice(0, hashAt) : rest;
  const qAt = beforeHash.indexOf('?');
  const path = qAt >= 0 ? beforeHash.slice(0, qAt) : beforeHash;
  const query = qAt >= 0 ? beforeHash.slice(qAt + 1) : '';
  // An '@' inside a parameter value is fine (Azure's user=me@server), unless what follows it, up to the next '&', has
  // a '/' or '?': that is a host followed by a path or query, so the password held '?k=v' and the real host follows.
  const queryAmbiguous = query.split('&').some((part) => {
    const at = part.indexOf('@'); const eq = part.indexOf('=');
    if (at < 0) return false;
    if (eq < 0 || at < eq) return true;
    return /[/?]/.test(part.slice(at + 1));
  });
  if (hashAt >= 0 || path.includes('@') || queryAmbiguous) throw new ConnectionConfigError(AMBIGUOUS);
}

function parseUrl(conn: string, where: string): URL {
  try { return new URL(conn); }
  catch { throw new ConnectionConfigError(`${where} is not a valid URL`); }
}

/** Host from a parsed URL: brackets stripped from IPv6, %-decoded (`%2Fvar%2Frun%2Fpostgresql` is a socket directory). */
const urlHost = (url: URL) => decode(url.hostname.replace(/^\[(.*)\]$/, '$1'));

function parsePostgresUrl(conn: string): ParsedConnection {
  const where = 'connection URL';
  rejectAmbiguousAuthority(conn);
  // A bracketed IPv6 host or an empty host both parse; a comma means several hosts, which libpq tries in turn.
  const authority = /^[a-z]+:\/\/([^/?#]*)/i.exec(conn)?.[1] ?? '';
  if (authority.slice(authority.lastIndexOf('@') + 1).includes(',')) throw new ConnectionConfigError('connection URLs with several hosts are not supported');
  const url = parseUrl(conn, where);
  const f: Fields = {}; const side: { hostaddr?: string } = {}; const notes: string[] = [];
  if (url.hostname) f.host = urlHost(url);
  if (url.port) f.port = parsePort(url.port, where);
  if (url.username) f.user = decode(url.username);
  if (url.password) f.password = decode(url.password);
  const db = decode(url.pathname.replace(/^\//, ''));
  if (db) f.database = db;
  const ignored: string[] = [];
  for (const [k, v] of queryPairs(url.search)) if (!applyKeyword(f, side, k, v, where)) ignored.push(k);
  settleHostaddr(f, side, notes);
  return { fields: f, ignored, notes };
}

/** pgJDBC: jdbc:postgresql://host[:port]/database?user=…&password=…&ssl=true&sslmode=…&sslrootcert=… */
function parseJdbcUrl(conn: string): ParsedConnection {
  const where = 'JDBC URL';
  const rest = conn.replace(/^jdbc:/i, '');
  if (!/^postgresql:\/\//i.test(rest)) throw new ConnectionConfigError('JDBC URLs must have the form jdbc:postgresql://host[:port]/database');
  rejectAmbiguousAuthority(rest);
  const authority = /^[a-z]+:\/\/([^/?#]*)/i.exec(rest)?.[1] ?? '';
  if (authority.slice(authority.lastIndexOf('@') + 1).includes(',')) throw new ConnectionConfigError('connection URLs with several hosts are not supported');
  const url = parseUrl(rest, where);
  const f: Fields = {}; const notes: string[] = [];
  if (url.hostname) f.host = urlHost(url);
  if (url.port) f.port = parsePort(url.port, where);
  // pgJDBC takes credentials only as properties; a user:password@ part is not part of its URL syntax.
  if (url.username || url.password) notes.push('JDBC URLs take user and password as query parameters; the user:password@ part is ignored');
  const db = decode(url.pathname.replace(/^\//, ''));
  if (db) f.database = db;
  const ignored: string[] = [];
  let ssl = false;
  for (const [k, v] of queryPairs(url.search)) {
    switch (k) {
      case 'user': f.user = v; break;
      case 'password': f.password = v; break;
      case 'ssl': ssl = v === '' || v === 'true'; break;
      case 'sslmode': f.sslmode = parseSslmode(v, where); break;
      case 'sslrootcert': f.sslrootcert = v; break;
      case 'sslfactory': if (v === 'org.postgresql.ssl.NonValidatingFactory') ssl = true; else ignored.push(k); break;
      case 'connectTimeout': case 'loginTimeout': f.connectTimeoutSeconds = parseInteger(v, `${k} in ${where}`, 1); break;
      case 'ApplicationName': f.applicationName = v; break;
      default: ignored.push(k);
    }
  }
  if (!f.sslmode && ssl) f.sslmode = 'require';
  return { fields: f, ignored, notes };
}

/** libpq keyword/value string: `host=… port=… dbname='my db'`, values optionally single-quoted with backslash escapes. */
function parseKeywords(conn: string): ParsedConnection {
  const where = 'connection string';
  const f: Fields = {}; const side: { hostaddr?: string } = {}; const notes: string[] = [];
  const ignored: string[] = [];
  let i = 0;
  const s = conn;
  const skipWs = () => { while (i < s.length && /\s/.test(s[i]!)) i++; };
  skipWs();
  while (i < s.length) {
    const key = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(i))?.[0];
    if (!key) throw new ConnectionConfigError(`${where}: expected keyword=value`);
    i += key.length; skipWs();
    if (s[i] !== '=') throw new ConnectionConfigError(`${where}: missing "=" after ${key}`);
    i++; skipWs();
    let value = '';
    if (s[i] === "'") {
      i++;
      let closed = false;
      while (i < s.length) {
        const ch = s[i]!;
        if (ch === '\\' && i + 1 < s.length) { value += s[i + 1]; i += 2; continue; }
        if (ch === "'") { closed = true; i++; break; }
        value += ch; i++;
      }
      if (!closed) throw new ConnectionConfigError(`${where}: unterminated quoted value for ${key}`);
    } else {
      while (i < s.length && !/\s/.test(s[i]!)) {
        if (s[i] === '\\' && i + 1 < s.length) { value += s[i + 1]; i += 2; continue; }
        value += s[i]; i++;
      }
    }
    if (!applyKeyword(f, side, key.toLowerCase(), value, where)) ignored.push(key);
    skipWs();
  }
  settleHostaddr(f, side, notes);
  return { fields: f, ignored, notes };
}

/** Parses any supported connection string form. Errors never include the input (it may hold a password). */
export function parseConnectionString(conn: string): ParsedConnection {
  const c = conn.trim();
  if (/^postgres(ql)?:\/\//i.test(c)) return parsePostgresUrl(c);
  if (/^jdbc:/i.test(c)) return parseJdbcUrl(c);
  if (/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(c)) return parseKeywords(c);
  throw new ConnectionConfigError('unrecognised connection string: expected postgres://…, jdbc:postgresql://… or key=value pairs');
}

/** Password file lookup with libpq's rules: first matching line wins, `*` matches anything, `\:` and `\\` escape. */
function pgpassLookup(file: string, r: { host: string; port: number; database: string; user: string }, notices: string[]): string | undefined {
  let st;
  try { st = statSync(file); } catch { return undefined; }
  if (!st.isFile()) return undefined;
  if (process.platform !== 'win32' && (st.mode & 0o077) !== 0) {
    notices.push(`password file "${file}" has group or world access; permissions should be u=rw (0600) or less. Ignoring it.`);
    return undefined;
  }
  let text: string;
  try { text = readFileSync(file, 'utf8'); } catch { return undefined; }
  const host = isSocket(r.host) ? 'localhost' : r.host;
  const want = [host, String(r.port), r.database, r.user];
  for (const raw of text.split(/\r?\n/)) {
    if (!raw || raw.startsWith('#')) continue;
    const fields: string[] = [];
    let cur = '';
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i]!;
      if (ch === '\\' && i + 1 < raw.length) { cur += raw[++i]; continue; }
      if (ch === ':' && fields.length < 4) { fields.push(cur); cur = ''; continue; }
      cur += ch;
    }
    fields.push(cur);
    if (fields.length < 5) continue;
    if (want.every((w, k) => fields[k] === '*' || fields[k] === w)) return fields[4];
  }
  return undefined;
}

/**
 * Resolves the connection: explicit option → value from `url` → PG* environment variables → the password file
 * (password only; `PGPASSFILE` or `~/.pgpass`) → defaults.
 */
export function resolveConnection(opts: ConnectionOptions, env: NodeJS.ProcessEnv = process.env): ResolvedConnection {
  const notices: string[] = [];
  const fromUrl: ParsedConnection = opts.url ? parseConnectionString(opts.url) : { fields: {}, ignored: [], notes: [] };
  if (fromUrl.ignored.length) {
    // With a password in the string, an unencoded '&' in it would turn its tail into a parameter name: give a count only.
    notices.push(fromUrl.fields.password
      ? `ignoring ${fromUrl.ignored.length} unsupported connection parameter(s)`
      : `ignoring unsupported connection parameter(s): ${fromUrl.ignored.join(', ')}`);
  }
  notices.push(...fromUrl.notes);
  const u = fromUrl.fields;
  const e = (k: string) => (env[k] === undefined || env[k] === '' ? undefined : env[k]);

  const host = opts.host ?? u.host ?? e('PGHOST') ?? 'localhost';
  const envPort = e('PGPORT');
  const port = opts.port ?? u.port ?? (envPort !== undefined ? parseInteger(envPort, 'PGPORT', 1, 65535) : 5432);
  let user = opts.user ?? u.user ?? e('PGUSER');
  if (user === undefined) { try { user = userInfo().username; } catch { user = 'postgres'; } }
  const database = opts.database ?? u.database ?? e('PGDATABASE') ?? user;
  const envSsl = e('PGSSLMODE');
  const explicitSsl = opts.sslmode ?? u.sslmode ?? (envSsl !== undefined ? parseSslmode(envSsl, 'PGSSLMODE') : undefined);
  let sslrootcert: string | null = opts.sslrootcert ?? u.sslrootcert ?? e('PGSSLROOTCERT') ?? null;
  const systemTrust = sslrootcert === 'system';
  if (systemTrust) sslrootcert = null;
  const envTimeout = e('PGCONNECT_TIMEOUT');
  const connectTimeoutSeconds = opts.connectTimeoutSeconds ?? u.connectTimeoutSeconds ?? (envTimeout !== undefined ? parseInteger(envTimeout, 'PGCONNECT_TIMEOUT', 1) : 10);
  const statementTimeoutSeconds = opts.statementTimeoutSeconds ?? 60;
  const applicationName = opts.applicationName ?? u.applicationName ?? e('PGAPPNAME') ?? 'verdant';
  for (const [what, v] of [['connect timeout', connectTimeoutSeconds], ['statement timeout', statementTimeoutSeconds]] as const) {
    if (!Number.isInteger(v) || v < 1) throw new ConnectionConfigError(`invalid ${what}: must be a whole number of seconds >= 1`);
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConnectionConfigError('invalid port: must be an integer between 1 and 65535');

  let sslmode: SslMode;
  if (explicitSsl) sslmode = explicitSsl;
  else if (isSocket(host)) sslmode = 'disable';
  else if (isLocal(host)) sslmode = 'prefer';
  else if (sslrootcert || systemTrust) sslmode = 'verify-full';
  else {
    sslmode = 'require';
    notices.push('connecting with TLS but without verifying the server certificate (sslmode=require). For a hosted database, pass --sslrootcert <CA bundle> and --sslmode verify-full.');
  }
  if (sslrootcert && (sslmode === 'disable' || sslmode === 'prefer' || sslmode === 'require')) {
    notices.push(`sslrootcert is not used with sslmode=${sslmode}; use --sslmode verify-full (or verify-ca) to verify the server certificate.`);
  }
  if ((sslmode === 'verify-ca' || sslmode === 'verify-full') && !sslrootcert) {
    notices.push(`no sslrootcert given: verifying the server certificate (sslmode=${sslmode}) against Node's default trust store.`);
  }

  let password: string | undefined; let passwordSource: ResolvedConnection['passwordSource'] = null;
  // An empty password counts as none (as in libpq), so an empty prompt entry falls through to PGPASSWORD and .pgpass.
  if (opts.password) { password = opts.password; passwordSource = 'option'; }
  else if (u.password) { password = u.password; passwordSource = 'url'; }
  else if (e('PGPASSWORD') !== undefined) { password = e('PGPASSWORD'); passwordSource = 'env'; }
  else {
    const file = e('PGPASSFILE') ?? join(homedir(), '.pgpass');
    password = pgpassLookup(file, { host, port, database, user }, notices);
    if (password !== undefined) passwordSource = 'pgpass';
  }

  const resolved = { host, port, database, user, passwordSource, sslmode, sslrootcert, connectTimeoutSeconds, statementTimeoutSeconds, applicationName, notices } as Omit<ResolvedConnection, 'password'>;
  Object.defineProperty(resolved, 'password', { value: password, enumerable: false, writable: false });
  return resolved as ResolvedConnection;
}

/** The postgres.js `ssl` setting for a resolved connection. `ca` is the CA bundle's contents. */
export function sslOptions(r: ResolvedConnection, ca?: string | Buffer): Options<Record<string, never>>['ssl'] {
  switch (r.sslmode) {
    case 'disable': return false;
    case 'prefer': return 'prefer';
    case 'require': return { rejectUnauthorized: false };
    case 'verify-ca': return { ...(ca ? { ca } : {}), rejectUnauthorized: true, checkServerIdentity: () => undefined };
    case 'verify-full': {
      const host = r.host;
      return {
        ...(ca ? { ca } : {}), rejectUnauthorized: true,
        // SNI takes host names only; the identity check below covers IP addresses too.
        ...(isIP(host) ? {} : { servername: host }),
        checkServerIdentity: (_name: string, cert: PeerCertificate) => checkServerIdentity(host, cert),
      };
    }
  }
}

/** postgres.js options (never a URL). Reads the CA bundle once; a missing or unreadable file fails here, before connecting. */
export function postgresOptions(r: ResolvedConnection): Options<Record<string, never>> {
  let ca: Buffer | undefined;
  if (r.sslrootcert && (r.sslmode === 'verify-ca' || r.sslmode === 'verify-full')) {
    try { ca = readFileSync(r.sslrootcert); }
    catch (e) { throw new ConnectionConfigError(`cannot read sslrootcert file ${r.sslrootcert}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`); }
  }
  const socket = isSocket(r.host);
  return {
    ...(socket ? { path: `${r.host.replace(/\/$/, '')}/.s.PGSQL.${r.port}` } : { host: [r.host], port: [r.port] }),
    database: r.database,
    username: r.user,
    ...(r.password !== undefined ? { password: r.password } : {}),
    ssl: socket ? false : sslOptions(r, ca),
    max: 1,
    prepare: false,
    connect_timeout: r.connectTimeoutSeconds,
    idle_timeout: 0,
    // Server notices would otherwise go to stdout, which may be carrying the document.
    onnotice: () => {},
    connection: { application_name: r.applicationName, default_transaction_read_only: true },
  } as Options<Record<string, never>>;
}

/** Every resolved field except the password, for handing to another process (the password goes separately, via PGPASSWORD). */
export function connectionForChild(r: ResolvedConnection): ConnectionOptions {
  return {
    host: r.host, port: r.port, database: r.database, user: r.user, sslmode: r.sslmode,
    ...(r.sslrootcert ? { sslrootcert: r.sslrootcert } : {}),
    connectTimeoutSeconds: r.connectTimeoutSeconds, statementTimeoutSeconds: r.statementTimeoutSeconds, applicationName: r.applicationName,
  };
}

/** Host (with port) and database, for error panels and messages. */
export function connectionLabel(r: ResolvedConnection): { host: string; database: string } {
  const host = isSocket(r.host) ? r.host : r.host.includes(':') ? `[${r.host}]:${r.port}` : `${r.host}:${r.port}`;
  return { host, database: r.database };
}

/**
 * An error message with connection URLs and key=value passwords masked. If the message still contains the password
 * itself, the text is withheld entirely (replacing the password in place could reveal it, e.g. a password "per" in
 * "permission denied"); only the error code or class remains.
 */
export function sanitizeConnectionError(e: unknown, r?: ResolvedConnection): string {
  const msg = maskCredentials(String((e as Error)?.message ?? e));
  const pw = r?.password;
  if (pw && msg.includes(pw)) {
    const code = (e as { code?: unknown })?.code;
    const kind = typeof code === 'string' && code ? `code ${code}` : (e as Error)?.name || 'Error';
    return `error text withheld (it contained the password); ${kind}`;
  }
  return msg;
}

const CERT_CODES = new Set([
  'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_UNTRUSTED', 'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'CERT_SIGNATURE_FAILURE',
]);

/** A one-line suggestion for common connection failures, or null. */
export function connectionHint(e: unknown, r?: ResolvedConnection): string | null {
  const err = e as { code?: string; message?: string };
  const code = err?.code ?? '';
  const msg = String(err?.message ?? '');
  const where = r ? connectionLabel(r) : null;
  if (code === '28P01' || /password authentication failed/i.test(msg)) {
    return 'authentication failed: check the user name and the password (PGPASSWORD, ~/.pgpass, the URL, or --password-prompt).';
  }
  if (/no pg_hba\.conf entry/i.test(msg)) {
    return 'the server requires SSL or your IP isn\'t allowed (no pg_hba.conf entry): try --sslmode verify-full with --sslrootcert, and check that your address is allowed.';
  }
  if (CERT_CODES.has(code) || /certificate/i.test(msg) && !/altnames/i.test(msg) && code !== 'ERR_TLS_CERT_ALTNAME_INVALID') {
    return 'the server certificate could not be verified: check --sslrootcert (for AWS RDS, the global bundle from https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem).';
  }
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID' || /altnames/i.test(msg)) {
    return `the server certificate does not name ${r ? r.host : 'this host'}: connect using the hostname in the certificate (the RDS endpoint, not an IP address or alias), or use --sslmode verify-ca.`;
  }
  if (code === 'CONNECT_TIMEOUT' || code === 'ETIMEDOUT' || /timeout expired|CONNECT_TIMEOUT/i.test(msg)) {
    return `timed out connecting${where ? ` to ${where.host}` : ''}: check network, VPN, and the security group / firewall rules for your address.`;
  }
  if (code === 'ECONNREFUSED') return `connection refused${where ? ` by ${where.host}` : ''}: check the host and port, and that the server is running.`;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `host${r ? ` ${r.host}` : ''} not found: check the host name (and VPN or private DNS).`;
  if (code === '42501' && /permission denied for database/i.test(msg)) {
    return `the role lacks CONNECT on the database: GRANT CONNECT ON DATABASE ${where?.database ?? '<db>'} TO <role>.`;
  }
  if (code === '3D000') return `database ${where?.database ?? ''} does not exist: check --dbname.`.replace('  ', ' ');
  if (code === '55P03') return 'a table is locked by another session (a migration or VACUUM FULL?): retry when it has finished.';
  if (code === '57014') return 'a catalog query exceeded the statement timeout: raise --statement-timeout.';
  if (/does not support SSL|server does not support/i.test(msg)) return 'the server does not accept TLS: use --sslmode prefer or disable (local servers only).';
  return null;
}
