import postgres, { type TransactionSql } from 'postgres';
import {
  resolveConnection, postgresOptions, sanitizeConnectionError, connectionHint, connectionLabel, ConnectionConfigError,
  type ConnectionOptions, type ResolvedConnection,
} from './connection.ts';

export interface SessionOptions {
  /** Environment for PG* variables and PGPASSFILE (default process.env). */
  env?: NodeJS.ProcessEnv;
  /** Receives advisory notices (insecure TLS default, ignored parameters, unsafe password file). */
  onNotice?: (message: string) => void;
}

/** A live-database failure. The message is sanitized (no URLs with credentials, no password); `hint` suggests a fix. */
export class LiveExtractError extends Error {
  override name = 'LiveExtractError';
  constructor(message: string, public hint: string | null, public code: string | undefined, public target: { host: string; database: string }) { super(message); }
}

export const asConnectionOptions = (conn: string | ConnectionOptions): ConnectionOptions => (typeof conn === 'string' ? { url: conn } : conn);

/**
 * Connects and runs `fn` inside one repeatable-read, read-only transaction (every query sees the same catalog
 * snapshot) with the production-safety limits applied: statement_timeout, lock_timeout 5s,
 * idle_in_transaction_session_timeout 60s. The session itself starts with default_transaction_read_only and the
 * application name (visible to DBAs in pg_stat_activity). One connection, closed afterwards.
 */
export async function withSession<T>(conn: string | ConnectionOptions, opts: SessionOptions, fn: (tx: TransactionSql, r: ResolvedConnection) => Promise<T>): Promise<T> {
  const r = resolveConnection(asConnectionOptions(conn), opts.env ?? process.env);
  for (const n of r.notices) opts.onNotice?.(n);
  const sql = postgres(postgresOptions(r));
  try {
    return await sql.begin('isolation level repeatable read read only', async (tx) => {
      // postgres.js drops empty-string startup parameters, so the search_path is set here instead.
      await tx`select set_config('search_path', '', true), set_config('statement_timeout', ${`${r.statementTimeoutSeconds}s`}, true),
        set_config('lock_timeout', '5s', true), set_config('idle_in_transaction_session_timeout', '60s', true)`;
      return fn(tx, r);
    }) as T;
  } catch (e) {
    if (e instanceof LiveExtractError || e instanceof ConnectionConfigError) throw e;
    throw new LiveExtractError(sanitizeConnectionError(e, r), connectionHint(e, r), (e as { code?: string }).code, connectionLabel(r));
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** SQLSTATEs that mean "this role or server cannot run this catalog query", as opposed to a broken connection. */
const DEGRADABLE = new Set(['42501', '42883', '0A000', '55P03']);
export const isDegradable = (e: unknown) => DEGRADABLE.has((e as { code?: string })?.code ?? '');
