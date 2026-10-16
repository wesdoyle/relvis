import type { TransactionSql } from 'postgres';
import { resolveOptions, type ExtractOptions } from '../options.ts';
import type { Catalog, Constraint, TypeDef, Warning } from '../../model/types.ts';
import { mapColumn, mapFkAction, mapMatch, relkindToKind } from './map.ts';
import * as q from './queries.ts';
import { compareStrings } from '../../util/compare.ts';
import { connectionHint, connectionLabel, sanitizeConnectionError, type ConnectionOptions, type ResolvedConnection } from './connection.ts';
import { isDegradable, LiveExtractError, withSession, type SessionOptions } from './session.ts';

export { LiveExtractError } from './session.ts';
export type LiveExtractOptions = ExtractOptions & SessionOptions;

// Queries order by the database collation; results are re-sorted in code-unit order so output matches the dump extractor.
const byId = (a: { id: string }, b: { id: string }) => compareStrings(a.id, b.id);

/** What each optional query provides, for the warning when the role cannot run it. */
const OPTIONAL = {
  schemas: ['schemas', 'schema owners and comments'],
  inherits: ['inheritance and partitions', 'inheritance and partition links'],
  constraints: ['constraints', 'primary keys, foreign keys (and so relationships), unique, check and exclusion constraints'],
  indexes: ['indexes', 'indexes'],
  types: ['types', 'enum, domain and composite type definitions'],
  sequences: ['sequences', 'sequences and their owning columns'],
  viewDeps: ['view dependencies', 'view dependencies'],
  sizes: ['table sizes', 'table sizes'],
} as const;

export interface CatalogRows {
  version: string; db: string;
  schemas: q.SchemaRow[]; tables: q.TableRow[]; inherits: q.InheritRow[]; columns: q.ColumnRow[]; constraints: q.ConstraintRow[];
  indexes: q.IndexRow[]; types: q.TypeRow[]; sequences: q.SequenceRow[]; viewDeps: q.ViewDepRow[]; sizes: q.SizeRow[];
  /** Names (OPTIONAL[k][0]) of the catalog reads the role could not run. */
  denied: string[];
  /** False when the schemas query was denied (owners and comments are then unknown). */
  schemasRead: boolean;
}

/**
 * Runs every catalog query inside the session transaction, one after another. Tables and columns are required;
 * every other query runs in its own savepoint and, if the role or server cannot run it, is rolled back to the
 * savepoint, recorded as a `catalog_query_denied` warning, and treated as empty.
 */
export async function readCatalogRows(tx: TransactionSql, opts: Required<ExtractOptions>, r: ResolvedConnection, warnings: Warning[]): Promise<CatalogRows> {
  const [{ version, db }] = await tx<[{ version: string; db: string }]>`select current_setting('server_version') as version, current_database() as db`;
  const lockedRows = await q.qLocked(tx);
  const o = { ...opts, locked: lockedRows.map((l) => l.oid) };
  const required = async <T>(what: string, run: () => Promise<T>): Promise<T> => {
    try { return await run(); }
    catch (e) {
      throw new LiveExtractError(`could not read ${what}: ${sanitizeConnectionError(e, r)}. flowerd needs read access to the pg_catalog tables.`, connectionHint(e, r), (e as { code?: string }).code, connectionLabel(r));
    }
  };
  const denied: string[] = [];
  const optional = async <T>(key: keyof typeof OPTIONAL, run: (sp: TransactionSql) => Promise<T[]>): Promise<T[]> => {
    try { return await tx.savepoint((sp) => run(sp)) as T[]; }
    catch (e) {
      if (!isDegradable(e)) throw e;
      const [what, consequence] = OPTIONAL[key];
      denied.push(what);
      warnings.push({ code: 'catalog_query_denied', message: `Could not read ${what}: ${sanitizeConnectionError(e, r)}. The diagram may be missing ${consequence}.` });
      return [];
    }
  };
  const tables = await required('tables (pg_class)', () => q.qTables(tx, o));
  const columns = await required('columns (pg_attribute)', () => q.qColumns(tx, o));
  let schemasRead = true;
  const schemas = await optional('schemas', (sp) => q.qSchemas(sp, o));
  if (denied.includes(OPTIONAL.schemas[0])) schemasRead = false;
  const inherits = await optional('inherits', (sp) => q.qInherits(sp, o));
  const constraints = await optional('constraints', (sp) => q.qConstraints(sp, o));
  const indexes = await optional('indexes', (sp) => q.qIndexes(sp, o));
  const types = await optional('types', (sp) => q.qTypes(sp, o));
  const sequences = await optional('sequences', (sp) => q.qSequences(sp, o));
  const viewDeps = await optional('viewDeps', (sp) => q.qViewDeps(sp, o));
  const sizes = await optional('sizes', (sp) => q.qSizes(sp, o));
  const tableIds = new Set(tables.map((t) => `${t.schema}.${t.name}`));
  const locked = lockedRows.filter((l) => tableIds.has(l.name)).map((l) => l.name).sort(compareStrings);
  if (locked.length) {
    const shown = locked.slice(0, 5).join(', ') + (locked.length > 5 ? `, and ${locked.length - 5} more` : '');
    warnings.push({ code: 'table_locked', message: `${locked.length} table${locked.length === 1 ? ' was' : 's were'} locked by another session (${shown}): their column defaults, constraint definitions, indexes, partition bounds and sizes were not read.` });
  }
  return { version, db, schemas, tables, inherits, columns, constraints, indexes, types, sequences, viewDeps, sizes, denied, schemasRead };
}

/**
 * Extracts the catalog from a live database. `conn` is a connection string (postgres://, jdbc:postgresql:// or libpq
 * keywords) or connection options; see resolveConnection for how the rest is filled in. SELECT-only, in one
 * read-only transaction.
 */
export async function extractLive(conn: string | ConnectionOptions, options: LiveExtractOptions = {}): Promise<Catalog> {
  const o = resolveOptions(options);
  const warnings: Warning[] = [];
  const { version, db, schemas: schemaRows, tables, inherits, columns, constraints, indexes, types, sequences, viewDeps, sizes, schemasRead } =
    await withSession(conn, options, (tx, r) => readCatalogRows(tx, o, r, warnings));
  const sizeOf = new Map(sizes.map((s) => [`${s.schema}.${s.name}`, s.size_bytes]));
  const tableIds = new Set(tables.map((t) => `${t.schema}.${t.name}`));
  const partitionOf = new Map<string, string>(); const inheritsMap = new Map<string, string[]>();
  for (const r of inherits) {
    if (r.child_is_partition) partitionOf.set(r.child, r.parent);
    else inheritsMap.set(r.child, [...(inheritsMap.get(r.child) ?? []), r.parent]);
  }
  const seqByColumn = new Map(sequences.filter((s) => s.owner_table).map((s) => [`${s.owner_table}.${s.owner_column}`, `${s.schema}.${s.name}`]));

  const outConstraints: Constraint[] = constraints.map((r) => {
    const table = `${r.schema}.${r.table}`;
    const kind = ({ p: 'primary', f: 'foreign', u: 'unique', c: 'check', x: 'exclusion' } as const)[r.contype as 'p' | 'f' | 'u' | 'c' | 'x'] ?? 'check';
    let references: Constraint['references'] = null;
    if (kind === 'foreign') {
      const refTable = `${r.ref_schema}.${r.ref_table}`;
      if (!tableIds.has(refTable)) warnings.push({ code: 'fk_target_excluded', message: `${table}.${r.name} references ${refTable}, which is outside the extracted schemas`, object: `${table}.${r.name}` });
      references = { table: refTable, columns: r.ref_columns ?? [], onDelete: mapFkAction(r.on_delete), onUpdate: mapFkAction(r.on_update), match: mapMatch(r.match), deferrable: r.deferrable, initiallyDeferred: r.initially_deferred };
    }
    return { id: `${table}.${r.name}`, table, kind, name: r.name, columns: r.columns ?? [], references, definition: kind === 'check' || kind === 'exclusion' ? r.definition : null };
  });

  // Parity with pg_dump, which never emits CREATE SCHEMA public: list only schemas that own an extracted table, type or sequence.
  const used = new Set([...tables, ...types, ...sequences].map((x) => x.schema));
  // Without the schemas query, owners and comments are unknown but the names still follow from the objects.
  const schemas = schemasRead ? schemaRows : [...used].map((name) => ({ name, owner: null, comment: null }));

  return {
    database: { name: db, serverVersion: version, extractedAt: new Date().toISOString(), source: 'live' },
    schemas: schemas.filter((s) => used.has(s.name)).map((s) => ({ name: s.name, owner: s.owner, comment: s.comment })).sort((a, b) => compareStrings(a.name, b.name)),
    tables: tables.map((t) => {
      const id = `${t.schema}.${t.name}`;
      return { id, schema: t.schema, name: t.name, kind: relkindToKind(t.relkind, t.is_partition), comment: t.comment,
        rowEstimate: t.relkind === 'v' ? null : t.row_estimate, sizeBytes: t.relkind === 'v' ? null : (sizeOf.get(id) ?? null),
        partitionOf: partitionOf.get(id) ?? null, partitionBound: t.partition_bound, inherits: inheritsMap.get(id) ?? [] };
    }).sort(byId),
    columns: columns.map((c) => mapColumn(c, seqByColumn)).sort((a, b) => compareStrings(a.table, b.table) || a.ordinal - b.ordinal),
    constraints: outConstraints.sort(byId),
    indexes: indexes.map((i) => ({ id: `${i.schema}.${i.table}.${i.name}`, table: `${i.schema}.${i.table}`, name: i.name, definition: i.definition, columns: i.columns ?? [], expressions: i.expressions, unique: i.unique, primary: i.primary, predicate: i.predicate, method: i.method })).sort(byId),
    types: types.map((t): TypeDef => ({ id: `${t.schema}.${t.name}`, schema: t.schema, name: t.name, kind: t.typtype === 'e' ? 'enum' : t.typtype === 'd' ? 'domain' : 'composite', comment: t.comment, labels: t.labels, baseType: t.base_type, constraints: t.constraints, fields: t.fields })).sort(byId),
    sequences: sequences.map((s) => ({ id: `${s.schema}.${s.name}`, schema: s.schema, name: s.name, ownedBy: s.owner_table && s.owner_column ? { table: s.owner_table, column: s.owner_column } : null })).sort(byId),
    viewDependencies: viewDeps.map((v) => ({ view: v.view, references: v.references })).sort((a, b) => compareStrings(a.view, b.view) || compareStrings(a.references, b.references)),
    extraction: { warnings },
  };
}
