import type { Analysis, Catalog, Relationship } from '../model/types.ts';
import { compareStrings } from '../util/compare.ts';
import { isAuditColumn } from './audit.ts';
import { resolveAnalyzeOptions, type AnalyzeOptions } from './options.ts';

/**
 * A junction has exactly two non-audit FKs whose column union equals its primary key (so each lies within the PK).
 * Further FKs are allowed only when they are audit FKs, and at most two other columns may exist besides FK and
 * audit-named columns.
 */
export function findJunctions(catalog: Catalog, rels: Relationship[], options: AnalyzeOptions = {}): Analysis['junctions'] {
  const o = resolveAnalyzeOptions(options);
  const out: Analysis['junctions'] = [];
  const pk = new Map(catalog.constraints.filter((k) => k.kind === 'primary').map((k) => [k.table, k.columns]));
  const columnsOf = new Map<string, string[]>();
  for (const c of catalog.columns) columnsOf.set(c.table, [...(columnsOf.get(c.table) ?? []), c.name]);
  const byTable = new Map<string, Relationship[]>();
  for (const r of rels) byTable.set(r.from, [...(byTable.get(r.from) ?? []), r]);
  for (const [table, fks] of byTable) {
    const keyFks = fks.filter((r) => !r.audit);
    if (keyFks.length !== 2) continue;
    const pkCols = pk.get(table); if (!pkCols) continue;
    const fkCols = new Set(keyFks.flatMap((r) => r.fromColumns));
    if (pkCols.length !== fkCols.size || !pkCols.every((c) => fkCols.has(c))) continue;
    const anyFkCols = new Set(fks.flatMap((r) => r.fromColumns));
    const others = (columnsOf.get(table) ?? []).filter((c) => !anyFkCols.has(c) && !isAuditColumn(c, o.auditPatterns));
    if (others.length > 2) continue;
    // left/right follow primary-key column order, not constraint-name order (every FK column is in the PK here)
    const pkPos = (r: Relationship) => Math.min(...r.fromColumns.map((c) => pkCols.indexOf(c)));
    const [a, b] = [...keyFks].sort((x, y) => pkPos(x) - pkPos(y)) as [Relationship, Relationship];
    out.push({ table, left: a.to, right: b.to, leftConstraint: a.id, rightConstraint: b.id });
  }
  return out.sort((x, y) => compareStrings(x.table, y.table));
}
