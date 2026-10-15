import type { Relationship, SchemaDocument } from '../model/types.ts';
import { compareStrings } from '../util/compare.ts';

export interface NeighborhoodOptions { depth: 1 | 2 | 3; cap: number; hidden: Set<string>; includeAudit: boolean; collapseJunctions: boolean }
export interface Neighborhood { tables: string[]; relationships: Relationship[]; truncated: Record<string, number>; junctionEdges: Array<{ junction: string; left: string; right: string }> }

export function neighborhood(doc: SchemaDocument, focus: string, o: NeighborhoodOptions): Neighborhood {
  const junctionByTable = new Map(doc.analysis.junctions.map((j) => [j.table, j]));
  const rels = doc.analysis.relationships.filter((r) => (o.includeAudit || !r.audit) && !o.hidden.has(r.from) && !o.hidden.has(r.to));
  const adj = new Map<string, Set<string>>();
  const link = (a: string, b: string) => { adj.set(a, (adj.get(a) ?? new Set()).add(b)); adj.set(b, (adj.get(b) ?? new Set()).add(a)); };
  const junctionEdges: Array<{ junction: string; left: string; right: string }> = [];
  for (const r of rels) {
    if (o.collapseJunctions && junctionByTable.has(r.from)) continue;
    link(r.from, r.to);
  }
  if (o.collapseJunctions) for (const j of doc.analysis.junctions) if (!o.hidden.has(j.table) && !o.hidden.has(j.left) && !o.hidden.has(j.right)) { link(j.left, j.right); junctionEdges.push({ junction: j.table, left: j.left, right: j.right }); }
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
  return { tables, relationships: rels.filter((r) => set.has(r.from) && set.has(r.to) && !(o.collapseJunctions && junctionByTable.has(r.from))), truncated, junctionEdges: junctionEdges.filter((j) => set.has(j.left) && set.has(j.right)) };
}
