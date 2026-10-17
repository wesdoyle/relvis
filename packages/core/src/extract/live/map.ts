import type { Column, FkAction, TableKind } from '../../model/types.ts';
import type { ColumnRow } from './queries.ts';
export function mapFkAction(code: string): FkAction {
  switch (code) { case 'r': return 'restrict'; case 'c': return 'cascade'; case 'n': return 'set null'; case 'd': return 'set default'; default: return 'no action'; }
}
export function mapMatch(code: string): 'simple' | 'full' | 'partial' {
  return code === 'f' ? 'full' : code === 'p' ? 'partial' : 'simple';
}
export function relkindToKind(relkind: string, isPartition: boolean): TableKind {
  if (relkind === 'p') return 'partitioned';
  if (relkind === 'v') return 'view';
  if (relkind === 'm') return 'materialized_view';
  if (relkind === 'f') return 'foreign';
  return isPartition ? 'partition' : 'table';
}

/** attgenerated is 's' (stored) or, from PostgreSQL 18, 'v' (virtual); either way pg_attrdef holds the generation expression. */
export function mapColumn(c: ColumnRow, seqByColumn: Map<string, string>): Column {
  const table = `${c.schema}.${c.table}`;
  const generated = c.attgenerated === 's' || c.attgenerated === 'v';
  return { table, ordinal: c.ordinal, name: c.name, type: c.type, nullable: c.nullable,
    default: generated ? null : c.default, identity: c.identity, generated: generated ? c.default : null,
    comment: c.comment, sequence: seqByColumn.get(`${table}.${c.name}`) ?? null };
}
