import type { Catalog, Relationship } from '../model/types.ts';
export function computeImportance(catalog: Catalog, rels: Relationship[]): Record<string, number> {
  const deg = new Map<string, number>();
  for (const r of rels) { deg.set(r.from, (deg.get(r.from) ?? 0) + 1); deg.set(r.to, (deg.get(r.to) ?? 0) + 1); }
  const out: Record<string, number> = {};
  for (const t of catalog.tables) {
    const rows = Math.max(0, t.rowEstimate ?? 0);
    out[t.id] = Math.log2(1 + (deg.get(t.id) ?? 0)) + 0.25 * Math.log10(1 + rows);
  }
  return out;
}
