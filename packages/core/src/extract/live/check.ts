import type { Warning } from '../../model/types.ts';
import { resolveOptions, type ExtractOptions } from '../options.ts';
import type { ConnectionOptions } from './connection.ts';
import { connectionLabel } from './connection.ts';
import { readCatalogRows, readStatsRows } from './index.ts';
import { withSession, type SessionOptions } from './session.ts';

export interface CheckReport {
  /** Host (with port) and database as connected to. */
  target: { host: string; database: string };
  serverVersion: string;
  database: string;
  currentUser: string;
  superuser: boolean;
  /** True when the role is a superuser or holds any write privilege (see writeAccess). */
  canWrite: boolean;
  /** What makes the role able to write, e.g. "INSERT/UPDATE/DELETE/TRUNCATE on 3 tables". */
  writeAccess: string[];
  /** Schemas where PUBLIC (every role) holds CREATE — the default for schema public before PostgreSQL 15. */
  publicCreateSchemas: string[];
  /** flowerd's own session: always read-only transactions. */
  sessionReadOnly: boolean;
  /** The role (or role-in-database) setting default_transaction_read_only = on. */
  roleReadOnly: boolean;
  /** The server is a hot standby (read replica). */
  inRecovery: boolean;
  tls: { inUse: boolean; protocol: string | null; cipher: string | null; verified: false | 'certificate' | 'certificate and host name'; sslmode: string };
  session: { applicationName: string; statementTimeout: string; lockTimeout: string; idleInTransactionSessionTimeout: string };
  /** Catalog reads this role cannot run (the diagram would be missing what they provide). */
  denied: string[];
  /** Usage-statistics reads this role cannot run (the cleanup findings would be missing what they provide). */
  statsDenied: string[];
  warnings: Warning[];
}

/** Connects exactly as extraction does and reports what flowerd would see. Never includes the password. */
export async function checkConnection(conn: string | ConnectionOptions, options: ExtractOptions & SessionOptions = {}): Promise<CheckReport> {
  const o = resolveOptions(options);
  return withSession(conn, options, async (tx, r) => {
    const [info] = await tx<[{
      version: string; db: string; usr: string; superuser: boolean; tx_read_only: string; in_recovery: boolean;
      app: string; stmt: string; lock: string; idle: string;
    }]>`
      select current_setting('server_version') as version, current_database() as db, current_user as usr,
        coalesce((select rolsuper from pg_roles where rolname = current_user), false) as superuser,
        current_setting('transaction_read_only') as tx_read_only, pg_is_in_recovery() as in_recovery,
        current_setting('application_name') as app, current_setting('statement_timeout') as stmt,
        current_setting('lock_timeout') as lock, current_setting('idle_in_transaction_session_timeout') as idle`;
    const [ro] = await tx<[{ role_read_only: boolean }]>`
      select coalesce(bool_or(lower(split_part(cfg, '=', 2)) in ('on', 'true', 'yes', '1')), false) as role_read_only
      from pg_db_role_setting s cross join lateral unnest(s.setconfig) cfg
      where split_part(cfg, '=', 1) = 'default_transaction_read_only'
        and s.setrole in (0, (select oid from pg_roles where rolname = current_user))
        and s.setdatabase in (0, (select oid from pg_database where datname = current_database()))`;
    const [priv] = await tx<[{ writable_tables: number; create_schemas: string[] | null; public_create: string[] | null; create_db: boolean }]>`
      select
        (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where c.relkind in ('r','p','v','m','f') and n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_toast%'
            and has_table_privilege(c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE')) as writable_tables,
        (select array_agg(n.nspname order by n.nspname) from pg_namespace n
          where n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_toast%' and n.nspname not like 'pg_temp%'
            and has_schema_privilege(n.oid, 'CREATE')) as create_schemas,
        (select array_agg(n.nspname order by n.nspname) from pg_namespace n
          where exists (select 1 from aclexplode(n.nspacl) a where a.grantee = 0 and a.privilege_type = 'CREATE')) as public_create,
        has_database_privilege(current_database(), 'CREATE') as create_db`;
    const [ssl] = await tx<[{ ssl: boolean; version: string | null; cipher: string | null } | undefined]>`
      select ssl, version, cipher from pg_stat_ssl where pid = pg_backend_pid()`;
    const warnings: Warning[] = [];
    const rows = await readCatalogRows(tx, o, r, warnings);
    // The same savepointed queries extraction runs, so check reports exactly what extraction would be missing. Their warnings are not repeated here.
    const statsDenied: string[] = [];
    await readStatsRows(tx, rows.lockedOids, r, [], statsDenied);

    const writeAccess: string[] = [];
    if (info.superuser) writeAccess.push('superuser');
    if (priv.writable_tables > 0) writeAccess.push(`INSERT/UPDATE/DELETE/TRUNCATE on ${priv.writable_tables} table${priv.writable_tables === 1 ? '' : 's'}`);
    if (priv.create_schemas?.length) writeAccess.push(`CREATE on schema${priv.create_schemas.length === 1 ? '' : 's'} ${priv.create_schemas.join(', ')}`);
    if (priv.create_db) writeAccess.push('CREATE on the database');
    const inUse = ssl?.ssl ?? false;
    const verified = !inUse ? false : r.sslmode === 'verify-full' ? 'certificate and host name' : r.sslmode === 'verify-ca' ? 'certificate' : false;
    return {
      target: connectionLabel(r),
      serverVersion: info.version, database: info.db, currentUser: info.usr, superuser: info.superuser,
      canWrite: writeAccess.length > 0, writeAccess, publicCreateSchemas: priv.public_create ?? [],
      sessionReadOnly: info.tx_read_only === 'on', roleReadOnly: ro?.role_read_only ?? false, inRecovery: info.in_recovery,
      tls: { inUse, protocol: inUse ? ssl?.version ?? null : null, cipher: inUse ? ssl?.cipher ?? null : null, verified, sslmode: r.sslmode },
      session: { applicationName: info.app, statementTimeout: info.stmt, lockTimeout: info.lock, idleInTransactionSessionTimeout: info.idle },
      denied: rows.denied, statsDenied,
      warnings,
    };
  });
}
