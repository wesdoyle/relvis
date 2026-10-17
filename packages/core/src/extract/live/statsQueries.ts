// Usage-statistics queries. They run in the extractor's snapshot transaction after the catalog queries (see live/index.ts).
import type { TransactionSql as Sql } from 'postgres';

const ISO = `'YYYY-MM-DD"T"HH24:MI:SS"Z"'`;
const isoCol = (sql: Sql, expr: string) => sql.unsafe(`to_char(${expr} at time zone 'utc', ${ISO})`);

export interface StatsContextRow { collected_at: string; stats_reset: string | null; server_started_at: string | null; in_recovery: boolean; server_version_num: number }
export const qStatsContext = (sql: Sql) => sql<StatsContextRow[]>`
  select ${isoCol(sql, 'now()')} as collected_at,
    (select ${isoCol(sql, 'stats_reset')} from pg_stat_database where datname = current_database()) as stats_reset,
    ${isoCol(sql, 'pg_postmaster_start_time()')} as server_started_at,
    pg_is_in_recovery() as in_recovery,
    current_setting('server_version_num')::int as server_version_num`;

export interface TableStatsRow {
  schema: string; name: string; seq_scan: number | null; idx_scan: number | null; last_seq_scan: string | null; last_idx_scan: string | null;
  n_tup_ins: number | null; n_tup_upd: number | null; n_tup_del: number | null; n_live_tup: number | null; n_dead_tup: number | null; n_mod_since_analyze: number | null;
  last_vacuum: string | null; last_autovacuum: string | null; last_analyze: string | null; last_autoanalyze: string | null;
}
/** `hasLastScan`: last_seq_scan / last_idx_scan exist (PostgreSQL 16+). */
export const qTableStats = (sql: Sql, hasLastScan: boolean) => sql<TableStatsRow[]>`
  select schemaname as schema, relname as name,
    seq_scan::float8 as seq_scan, idx_scan::float8 as idx_scan,
    ${hasLastScan ? isoCol(sql, 'last_seq_scan') : sql`null::text`} as last_seq_scan,
    ${hasLastScan ? isoCol(sql, 'last_idx_scan') : sql`null::text`} as last_idx_scan,
    n_tup_ins::float8 as n_tup_ins, n_tup_upd::float8 as n_tup_upd, n_tup_del::float8 as n_tup_del,
    n_live_tup::float8 as n_live_tup, n_dead_tup::float8 as n_dead_tup, n_mod_since_analyze::float8 as n_mod_since_analyze,
    ${isoCol(sql, 'last_vacuum')} as last_vacuum, ${isoCol(sql, 'last_autovacuum')} as last_autovacuum,
    ${isoCol(sql, 'last_analyze')} as last_analyze, ${isoCol(sql, 'last_autoanalyze')} as last_autoanalyze
  from pg_stat_user_tables`;

export interface IndexStatsRow { schema: string; table: string; name: string; scans: number | null; last_scan: string | null; size_bytes: number | null }
/**
 * `locked`: oids (as text) of relations another session holds or awaits ACCESS EXCLUSIVE on. pg_relation_size opens
 * the index with a lock and would queue behind such a lock, so their sizes are left null.
 */
export const qIndexStats = (sql: Sql, hasLastScan: boolean, locked: string[]) => sql<IndexStatsRow[]>`
  select schemaname as schema, relname as table, indexrelname as name, idx_scan::float8 as scans,
    ${hasLastScan ? isoCol(sql, 'last_idx_scan') : sql`null::text`} as last_scan,
    case when indexrelid = any(${locked}::text[]::oid[]) or relid = any(${locked}::text[]::oid[]) then null
      else pg_relation_size(indexrelid)::float8 end as size_bytes
  from pg_stat_user_indexes`;

export interface ColumnStatsRow { schema: string; table: string; column: string; null_frac: number | null; n_distinct: number | null }
/**
 * pg_stats only returns columns the role may SELECT, so a limited role simply gets fewer rows. A table with
 * inheritance children has two rows per column (inherited true/false); the table's own row is preferred, and a
 * partitioned table, which only has the inherited row, keeps that.
 */
export const qColumnStats = (sql: Sql) => sql<ColumnStatsRow[]>`
  select distinct on (schemaname, tablename, attname)
    schemaname as schema, tablename as table, attname as column, null_frac::float8 as null_frac, n_distinct::float8 as n_distinct
  from pg_stats where schemaname not in ('pg_catalog', 'information_schema')
  order by schemaname, tablename, attname, inherited`;
