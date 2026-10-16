import type { Relationship, SchemaDocument } from '../model/types.ts';
import { compareStrings } from '../util/compare.ts';

export interface NeighborhoodOptions { depth: 1 | 2 | 3; cap: number; hidden: Set<string>; includeAudit: boolean; collapseJunctions: boolean; includeViews?: boolean }
export interface Neighborhood { tables: string[]; relationships: Relationship[]; truncated: Record<string, number>; junctionEdges: Array<{ junction: string; left: string; right: string }> }

/**
 * Tables within `depth` FK hops of `focus`. The focus is never hidden and never collapsed: a junction focus is drawn as
 * a normal table with its own FKs. A junction that is itself the target of an FK is an entity and is never collapsed.
 */
export function neighborhood(doc: SchemaDocument, focus: string, o: NeighborhoodOptions): Neighborhood {
  const hidden = new Set(o.hidden); hidden.delete(focus);
  const fkTargets = new Set(doc.analysis.relationships.filter((r) => r.from !== r.to).map((r) => r.to));
  const collapsed = o.collapseJunctions ? doc.analysis.junctions.filter((j) => j.table !== focus && !fkTargets.has(j.table)) : [];
  const junctionByTable = new Map(collapsed.map((j) => [j.table, j]));
  const rels = doc.analysis.relationships.filter((r) => (o.includeAudit || !r.audit) && !hidden.has(r.from) && !hidden.has(r.to));
  const adj = new Map<string, Set<string>>();
  const link = (a: string, b: string) => { adj.set(a, (adj.get(a) ?? new Set()).add(b)); adj.set(b, (adj.get(b) ?? new Set()).add(a)); };
  const junctionEdges: Array<{ junction: string; left: string; right: string }> = [];
  for (const r of rels) {
    if (junctionByTable.has(r.from)) continue;
    link(r.from, r.to);
  }
  for (const j of collapsed) if (!hidden.has(j.table) && !hidden.has(j.left) && !hidden.has(j.right)) { link(j.left, j.right); junctionEdges.push({ junction: j.table, left: j.left, right: j.right }); }
  if (o.includeViews) for (const v of doc.catalog.viewDependencies) if (!hidden.has(v.view) && !hidden.has(v.references)) link(v.view, v.references);
  const imp = doc.analysis.importance;
  const visited = new Set([focus]); let frontier = [focus]; const truncated: Record<string, number> = {};
  for (let d = 0; d < o.depth; d++) {
    const next: string[] = [];
    for (const t of frontier) {
      const nbrs = [...(adj.get(t) ?? [])].filter((n) => !visited.has(n)).sort((a, b) => (imp[b] ?? 0) - (imp[a] ?? 0) || compareStrings(a, b));
      const room = Math.max(0, o.cap - visited.size);
      const take = nbrs.slice(0, room);
      if (nbrs.length > take.length) truncated[t] = nbrs.length - take.length;
      for (const n of take) { visited.add(n); next.push(n); }
    }
    frontier = next;
  }
  const tables = [...visited];
  const set = new Set(tables);
  return { tables, relationships: rels.filter((r) => set.has(r.from) && set.has(r.to) && !junctionByTable.has(r.from)), truncated, junctionEdges: junctionEdges.filter((j) => set.has(j.left) && set.has(j.right)) };
}
