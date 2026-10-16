// Queries run inside the extractor's snapshot transaction (see live/index.ts).
import type { TransactionSql as Sql } from 'postgres';

/** `locked`: oids (as text) of relations with an ACCESS EXCLUSIVE lock held or requested by another session (see qLocked). */
type Opt = { includeSchemas: string[]; excludeSchemas: string[]; locked?: string[] };

/**
 * `expr` unless relation `oidExpr` is locked, else null. pg_get_expr and pg_get_constraintdef take a lock on the
 * relation; behind a migration's ACCESS EXCLUSIVE lock they would wait (and make later sessions queue behind us).
 */
function unlessLocked(sql: Sql, o: Opt, oidExpr: string, expr: string) {
  return sql`case when ${sql.unsafe(oidExpr)} = any(${o.locked ?? []}::text[]::oid[]) then null else ${sql.unsafe(expr)} end`;
}

/** Fragment: schema n (alias) passes include/exclude and is not a system schema. */
function nsFilter(sql: Sql, o: Opt, alias = 'n') {
  const col = sql.unsafe(`${alias}.nspname`);
  return sql`${col} not in ('pg_catalog','information_schema','pg_toast')
    and ${col} not like 'pg_toast%' and ${col} not like 'pg_temp%'
    and (cardinality(${o.includeSchemas}::text[]) = 0 or ${col} = any(${o.includeSchemas}::text[]))
    and not (${col} = any(${o.excludeSchemas}::text[]))`;
}
/** Fragment: object (classid, oid expr) is not owned by an extension. */
function notExt(sql: Sql, classid: string, oidExpr: string) {
  return sql.unsafe(`not exists (select 1 from pg_depend d where d.classid = '${classid}'::regclass and d.objid = ${oidExpr} and d.deptype = 'e')`);
}

export interface SchemaRow { name: string; owner: string; comment: string | null }
export const qSchemas = (sql: Sql, o: Opt) => sql<SchemaRow[]>`
  select n.nspname as name, pg_get_userbyid(n.nspowner) as owner, obj_description(n.oid, 'pg_namespace') as comment
  from pg_namespace n where ${nsFilter(sql, o)} and ${notExt(sql, 'pg_namespace', 'n.oid')} order by 1`;

export interface TableRow { schema: string; name: string; relkind: string; comment: string | null; row_estimate: number | null; is_partition: boolean; partition_bound: string | null }
export const qTables = (sql: Sql, o: Opt) => sql<TableRow[]>`
  select n.nspname as schema, c.relname as name, c.relkind, obj_description(c.oid, 'pg_class') as comment,
    case when c.reltuples < 0 then null else c.reltuples::bigint::float8 end as row_estimate,
    c.relispartition as is_partition, ${unlessLocked(sql, o, 'c.oid', 'pg_get_expr(c.relpartbound, c.oid)')} as partition_bound
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r','p','v','m','f') and ${nsFilter(sql, o)} and ${notExt(sql, 'pg_class', 'c.oid')}
  order by 1, 2`;

/**
 * Relations with an ACCESS EXCLUSIVE lock granted to, or awaited by, another session (a migration, VACUUM FULL,
 * REINDEX). Read once, before the other queries, which then skip the lock-taking functions for these relations.
 */
export interface LockedRow { oid: string; name: string; relkind: string }
export const qLocked = (sql: Sql) => sql<LockedRow[]>`
  select distinct l.relation::text as oid, n.nspname || '.' || c.relname as name, c.relkind
  from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
  where l.locktype = 'relation' and l.mode = 'AccessExclusiveLock' and l.pid <> pg_backend_pid()
    and l.database = (select oid from pg_database where datname = current_database())
  order by 2`;

/** Sizes are read separately from qTables so that a role without EXECUTE on pg_total_relation_size costs sizes only. */
export interface SizeRow { schema: string; name: string; size_bytes: number | null }
export const qSizes = (sql: Sql, o: Opt) => sql<SizeRow[]>`
  select n.nspname as schema, c.relname as name, ${unlessLocked(sql, o, 'c.oid', 'pg_total_relation_size(c.oid)::float8')} as size_bytes
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r','p','m','f') and ${nsFilter(sql, o)} and ${notExt(sql, 'pg_class', 'c.oid')}
  order by 1, 2`;

export interface InheritRow { child: string; parent: string; child_is_partition: boolean }
export const qInherits = (sql: Sql, o: Opt) => sql<InheritRow[]>`
  select cn.nspname || '.' || c.relname as child, pn.nspname || '.' || p.relname as parent, c.relispartition as child_is_partition
  from pg_inherits i join pg_class c on c.oid = i.inhrelid join pg_namespace cn on cn.oid = c.relnamespace
  join pg_class p on p.oid = i.inhparent join pg_namespace pn on pn.oid = p.relnamespace
  where ${nsFilter(sql, o, 'cn')} and c.relkind in ('r','p','f') and ${notExt(sql, 'pg_class', 'c.oid')} order by 1, 2`;

export interface ColumnRow { schema: string; table: string; ordinal: number; name: string; type: string; nullable: boolean; default: string | null; identity: 'always' | 'by default' | null; attgenerated: string; comment: string | null }
export const qColumns = (sql: Sql, o: Opt) => sql<ColumnRow[]>`
  select n.nspname as schema, c.relname as table, a.attnum as ordinal, a.attname as name,
    format_type(a.atttypid, a.atttypmod) as type, not a.attnotnull as nullable,
    ${unlessLocked(sql, o, 'c.oid', 'pg_get_expr(d.adbin, d.adrelid)')} as default,
    case a.attidentity when 'a' then 'always' when 'd' then 'by default' else null end as identity,
    a.attgenerated::text as attgenerated, col_description(c.oid, a.attnum) as comment
  from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  where a.attnum > 0 and not a.attisdropped and c.relkind in ('r','p','v','m','f')
    and ${nsFilter(sql, o)} and ${notExt(sql, 'pg_class', 'c.oid')}
  order by 1, 2, 3`;

export interface ConstraintRow { schema: string; table: string; name: string; contype: string; columns: string[] | null; ref_schema: string | null; ref_table: string | null; ref_columns: string[] | null; on_delete: string; on_update: string; match: string; deferrable: boolean; initially_deferred: boolean; definition: string | null }
export const qConstraints = (sql: Sql, o: Opt) => sql<ConstraintRow[]>`
  select n.nspname as schema, c.relname as table, con.conname as name, con.contype,
    -- check constraints list their columns in table order (conkey follows expression order, which a dump cannot reproduce)
    (select array_agg(a.attname order by case when con.contype = 'c' then k.attnum else k.ord end) from unnest(con.conkey) with ordinality k(attnum, ord)
       join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.attnum) as columns,
    fn.nspname as ref_schema, fc.relname as ref_table,
    (select array_agg(a.attname order by k.ord) from unnest(con.confkey) with ordinality k(attnum, ord)
       join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.attnum) as ref_columns,
    con.confdeltype as on_delete, con.confupdtype as on_update, con.confmatchtype as match,
    con.condeferrable as deferrable, con.condeferred as initially_deferred, ${unlessLocked(sql, o, 'con.conrelid', 'pg_get_constraintdef(con.oid)')} as definition
  from pg_constraint con join pg_class c on c.oid = con.conrelid join pg_namespace n on n.oid = c.relnamespace
  left join pg_class fc on fc.oid = con.confrelid left join pg_namespace fn on fn.oid = fc.relnamespace
  where con.contype in ('p','f','u','c','x') and con.conparentid = 0 and ${nsFilter(sql, o)} and ${notExt(sql, 'pg_class', 'c.oid')}
  order by 1, 2, 3`;

export interface IndexRow { schema: string; table: string; name: string; definition: string; columns: string[] | null; expressions: boolean; unique: boolean; primary: boolean; predicate: string | null; method: string }
export const qIndexes = (sql: Sql, o: Opt) => sql<IndexRow[]>`
  select n.nspname as schema, c.relname as table, ic.relname as name, pg_get_indexdef(i.indexrelid) as definition,
    (select array_agg(a.attname order by k.ord) from unnest(i.indkey::int2[]) with ordinality k(attnum, ord)
       join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum where k.attnum > 0 and k.ord <= i.indnkeyatts) as columns,
    exists (select 1 from unnest(i.indkey::int2[]) with ordinality k(attnum, ord) where k.attnum = 0 and k.ord <= i.indnkeyatts) as expressions,
    i.indisunique as unique, i.indisprimary as primary, pg_get_expr(i.indpred, i.indrelid) as predicate, am.amname as method
  from pg_index i join pg_class c on c.oid = i.indrelid join pg_namespace n on n.oid = c.relnamespace
  join pg_class ic on ic.oid = i.indexrelid join pg_am am on am.oid = ic.relam
  where ${nsFilter(sql, o)} and ${notExt(sql, 'pg_class', 'c.oid')} and not exists (select 1 from pg_inherits h where h.inhrelid = i.indexrelid)
    -- pg_get_indexdef and pg_get_expr lock the table: indexes of locked tables are left out (see qLocked)
    and not (i.indrelid = any(${o.locked ?? []}::text[]::oid[]))
  order by 1, 2, 3`;

export interface TypeRow { schema: string; name: string; typtype: string; comment: string | null; labels: string[] | null; base_type: string | null; constraints: string[] | null; fields: Array<{ name: string; type: string }> | null }
export const qTypes = (sql: Sql, o: Opt) => sql<TypeRow[]>`
  select n.nspname as schema, t.typname as name, t.typtype, obj_description(t.oid, 'pg_type') as comment,
    case when t.typtype = 'e' then (select array_agg(e.enumlabel order by e.enumsortorder) from pg_enum e where e.enumtypid = t.oid) end as labels,
    case when t.typtype = 'd' then format_type(t.typbasetype, t.typtypmod) end as base_type,
    case when t.typtype = 'd' then (select array_agg(pg_get_constraintdef(k.oid) order by k.conname) from pg_constraint k where k.contypid = t.oid) end as constraints,
    case when t.typtype = 'c' then (select json_agg(json_build_object('name', a.attname, 'type', format_type(a.atttypid, a.atttypmod)) order by a.attnum)
       from pg_attribute a where a.attrelid = t.typrelid and a.attnum > 0 and not a.attisdropped) end as fields
  from pg_type t join pg_namespace n on n.oid = t.typnamespace
  where t.typtype in ('e','d','c')
    and (t.typtype <> 'c' or exists (select 1 from pg_class r where r.oid = t.typrelid and r.relkind = 'c'))
    and ${nsFilter(sql, o)} and ${notExt(sql, 'pg_type', 't.oid')}
  order by 1, 2`;

export interface SequenceRow { schema: string; name: string; owner_table: string | null; owner_column: string | null }
export const qSequences = (sql: Sql, o: Opt) => sql<SequenceRow[]>`
  select n.nspname as schema, c.relname as name,
    case when dc.oid is null then null else dn.nspname || '.' || dc.relname end as owner_table, a.attname as owner_column
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  left join pg_depend d on d.classid = 'pg_class'::regclass and d.objid = c.oid and d.refclassid = 'pg_class'::regclass and d.deptype = 'a'
  left join pg_class dc on dc.oid = d.refobjid left join pg_namespace dn on dn.oid = dc.relnamespace
  left join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
  where c.relkind = 'S' and ${nsFilter(sql, o)} and ${notExt(sql, 'pg_class', 'c.oid')}
    and not exists (select 1 from pg_depend di where di.classid = 'pg_class'::regclass and di.objid = c.oid and di.deptype = 'i')
  order by 1, 2`;

export interface ViewDepRow { view: string; references: string }
export const qViewDeps = (sql: Sql, o: Opt) => sql<ViewDepRow[]>`
  select distinct vn.nspname || '.' || v.relname as view, tn.nspname || '.' || t.relname as references
  from pg_rewrite r join pg_class v on v.oid = r.ev_class
  join pg_depend d on d.objid = r.oid and d.classid = 'pg_rewrite'::regclass and d.refclassid = 'pg_class'::regclass and d.deptype = 'n'
  join pg_class t on t.oid = d.refobjid
  join pg_namespace vn on vn.oid = v.relnamespace join pg_namespace tn on tn.oid = t.relnamespace
  where v.relkind in ('v','m') and t.oid <> v.oid and t.relkind in ('r','p','v','m','f') and ${nsFilter(sql, o, 'vn')}
  order by 1, 2`;
