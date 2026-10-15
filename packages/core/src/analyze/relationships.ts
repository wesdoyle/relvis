import type { Catalog, Relationship } from '../model/types.ts';
import type { AnalyzeOptions } from './options.ts';
import { resolveAnalyzeOptions } from './options.ts';
import { isAuditColumn } from './audit.ts';
import { compareStrings } from '../util/compare.ts';

const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort(compareStrings).every((x, i) => x === [...b].sort(compareStrings)[i]);

export function deriveRelationships(catalog: Catalog, options: AnalyzeOptions): Relationship[] {
  const o = resolveAnalyzeOptions(options);
  const nullable = new Map(catalog.columns.map((c) => [`${c.table}.${c.name}`, c.nullable]));
  const uniqueSets = new Map<string, string[][]>();
  for (const k of catalog.constraints) if (k.kind === 'primary' || k.kind === 'unique') uniqueSets.set(k.table, [...(uniqueSets.get(k.table) ?? []), k.columns]);
  // an index with expression keys is unique over the expression, not over its plain columns
  for (const i of catalog.indexes) if (i.unique && !i.predicate && !i.expressions && i.columns.length) uniqueSets.set(i.table, [...(uniqueSets.get(i.table) ?? []), i.columns]);
  const rels: Relationship[] = [];
  for (const k of catalog.constraints) {
    if (k.kind !== 'foreign' || !k.references) continue;
    const isOne = (uniqueSets.get(k.table) ?? []).some((u) => sameSet(u, k.columns));
    rels.push({ id: k.id, from: k.table, fromColumns: k.columns, to: k.references.table, toColumns: k.references.columns,
      fromCardinality: isOne ? 'one' : 'many', fromOptional: k.columns.some((c) => nullable.get(`${k.table}.${c}`) ?? true),
      audit: k.columns.length === 1 && isAuditColumn(k.columns[0]!, o.auditPatterns) });
  }
  return rels.sort((a, b) => compareStrings(a.id, b.id));
}
