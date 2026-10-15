import postgres from 'postgres';
import { resolveOptions, type ExtractOptions } from '../options.ts';
import type { Catalog, Constraint, TypeDef, Warning } from '../../model/types.ts';
import { mapFkAction, mapMatch, relkindToKind } from './map.ts';
import * as q from './queries.ts';
import { compareStrings } from '../../util/compare.ts';

// Queries order by the database collation; results are re-sorted in code-unit order so output matches the dump extractor.
const byId = (a: { id: string }, b: { id: string }) => compareStrings(a.id, b.id);

export async function extractLive(connectionString: string, options: ExtractOptions = {}): Promise<Catalog> {
  const o = resolveOptions(options);
  const sql = postgres(connectionString, { max: 1, prepare: false, connection: { default_transaction_read_only: true } });
  const warnings: Warning[] = [];
  try {
    // One repeatable-read, read-only transaction: every query sees the same snapshot of the catalog.
    const { version, db, schemas, tables, inherits, columns, constraints, indexes, types, sequences, viewDeps } = await sql.begin('isolation level repeatable read read only', async (tx) => {
      // postgres.js drops empty-string startup parameters, so the search_path is set here instead.
      await tx`select set_config('search_path', '', false)`;
      const [{ version, db }] = await tx<[{ version: string; db: string }]>`select current_setting('server_version') as version, current_database() as db`;
      const [schemas, tables, inherits, columns, constraints, indexes, types, sequences, viewDeps] = await Promise.all([
        q.qSchemas(tx, o), q.qTables(tx, o), q.qInherits(tx, o), q.qColumns(tx, o), q.qConstraints(tx, o),
        q.qIndexes(tx, o), q.qTypes(tx, o), q.qSequences(tx, o), q.qViewDeps(tx, o),
      ]);
      return { version, db, schemas, tables, inherits, columns, constraints, indexes, types, sequences, viewDeps };
    });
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

    return {
      database: { name: db, serverVersion: version, extractedAt: new Date().toISOString(), source: 'live' },
      schemas: schemas.filter((s) => used.has(s.name)).map((s) => ({ name: s.name, owner: s.owner, comment: s.comment })).sort((a, b) => compareStrings(a.name, b.name)),
      tables: tables.map((t) => {
        const id = `${t.schema}.${t.name}`;
        return { id, schema: t.schema, name: t.name, kind: relkindToKind(t.relkind, t.is_partition), comment: t.comment,
          rowEstimate: t.relkind === 'v' ? null : t.row_estimate, sizeBytes: t.relkind === 'v' ? null : t.size_bytes,
          partitionOf: partitionOf.get(id) ?? null, partitionBound: t.partition_bound, inherits: inheritsMap.get(id) ?? [] };
      }).sort(byId),
      columns: columns.map((c) => {
        const table = `${c.schema}.${c.table}`;
        return { table, ordinal: c.ordinal, name: c.name, type: c.type, nullable: c.nullable,
          default: c.generated ? null : c.default, identity: c.identity, generated: c.generated ? c.default : null,
          comment: c.comment, sequence: seqByColumn.get(`${table}.${c.name}`) ?? null };
      }).sort((a, b) => compareStrings(a.table, b.table) || a.ordinal - b.ordinal),
      constraints: outConstraints.sort(byId),
      indexes: indexes.map((i) => ({ id: `${i.schema}.${i.table}.${i.name}`, table: `${i.schema}.${i.table}`, name: i.name, definition: i.definition, columns: i.columns ?? [], expressions: i.expressions, unique: i.unique, primary: i.primary, predicate: i.predicate, method: i.method })).sort(byId),
      types: types.map((t): TypeDef => ({ id: `${t.schema}.${t.name}`, schema: t.schema, name: t.name, kind: t.typtype === 'e' ? 'enum' : t.typtype === 'd' ? 'domain' : 'composite', comment: t.comment, labels: t.labels, baseType: t.base_type, constraints: t.constraints, fields: t.fields })).sort(byId),
      sequences: sequences.map((s) => ({ id: `${s.schema}.${s.name}`, schema: s.schema, name: s.name, ownedBy: s.owner_table && s.owner_column ? { table: s.owner_table, column: s.owner_column } : null })).sort(byId),
      viewDependencies: viewDeps.map((v) => ({ view: v.view, references: v.references })).sort((a, b) => compareStrings(a.view, b.view) || compareStrings(a.references, b.references)),
      extraction: { warnings },
    };
  } finally {
    await sql.end({ timeout: 5 });
  }
}
