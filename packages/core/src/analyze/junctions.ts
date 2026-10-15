import type { Analysis, Catalog, Relationship } from '../model/types.ts';
import { compareStrings } from '../util/compare.ts';

export function findJunctions(catalog: Catalog, rels: Relationship[]): Analysis['junctions'] {
  const out: Analysis['junctions'] = [];
  const pk = new Map(catalog.constraints.filter((k) => k.kind === 'primary').map((k) => [k.table, k.columns]));
  const colCount = new Map<string, number>();
  for (const c of catalog.columns) colCount.set(c.table, (colCount.get(c.table) ?? 0) + 1);
  const byTable = new Map<string, Relationship[]>();
  for (const r of rels) byTable.set(r.from, [...(byTable.get(r.from) ?? []), r]);
  for (const [table, fks] of byTable) {
    if (fks.length !== 2) continue;
    const pkCols = pk.get(table); if (!pkCols) continue;
    // left/right follow primary-key column order, not constraint-name order
    const pkPos = (r: Relationship) => Math.min(...r.fromColumns.map((c) => pkCols.indexOf(c)));
    const [a, b] = [...fks].sort((x, y) => pkPos(x) - pkPos(y)) as [Relationship, Relationship];
    const fkCols = new Set([...a.fromColumns, ...b.fromColumns]);
    if (pkCols.length !== fkCols.size || !pkCols.every((c) => fkCols.has(c))) continue;
    if ((colCount.get(table) ?? 0) - fkCols.size > 2) continue;
    out.push({ table, left: a.to, right: b.to, leftConstraint: a.id, rightConstraint: b.id });
  }
  return out.sort((x, y) => compareStrings(x.table, y.table));
}
