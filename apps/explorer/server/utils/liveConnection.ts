import { ConnectionConfigError, LiveExtractError, sanitizeConnectionError, type ConnectionOptions } from '@flowerd/core';
import { connectionTarget } from './connectionTarget';

/**
 * The connection for live mode. `flowerd serve` hands over every resolved field as NUXT_DATABASE_CONNECTION (JSON
 * without the password, which arrives as PGPASSWORD); Nuxt may already have parsed it. Otherwise DATABASE_URL (or
 * NUXT_DATABASE_URL), otherwise PG* variables if any name a host or database. Null when nothing is configured.
 */
export function connectionFromConfig(config: { databaseConnection?: unknown; databaseUrl?: unknown }, env: NodeJS.ProcessEnv): ConnectionOptions | null {
  const c = config.databaseConnection;
  if (c && typeof c === 'object') return c as ConnectionOptions;
  if (typeof c === 'string' && c) {
    try { return JSON.parse(c) as ConnectionOptions; }
    catch { throw new ConnectionConfigError('NUXT_DATABASE_CONNECTION is not valid JSON'); }
  }
  const url = (typeof config.databaseUrl === 'string' && config.databaseUrl) || env['DATABASE_URL'];
  if (url) return { url };
  if (env['PGHOST'] || env['PGDATABASE']) return {};
  return null;
}

export interface LiveFailure { message: string; hint: string; host: string | null; database: string | null }

const GENERIC_HINT = 'Check the connection settings, network access, and that the role can read pg_catalog.';

/** What the error panel shows: sanitized message, a hint, host and database. Never a user name or password. */
export function describeLiveFailure(e: unknown, conn: ConnectionOptions): LiveFailure {
  if (e instanceof LiveExtractError) return { message: e.message, hint: e.hint ?? GENERIC_HINT, host: e.target.host, database: e.target.database };
  const message = sanitizeConnectionError(e).split(conn.password ?? '\u0000').join('***');
  const fromUrl = conn.url ? connectionTarget(conn.url) : { host: null, database: null };
  const host = conn.host ? (conn.port ? `${conn.host}:${conn.port}` : conn.host) : fromUrl.host;
  return { message, hint: e instanceof ConnectionConfigError ? 'Fix the connection settings and restart the server.' : GENERIC_HINT, host, database: conn.database ?? fromUrl.database };
}
