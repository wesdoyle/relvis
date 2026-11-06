import type { Relationship, SchemaDocument } from '../model/types.ts';
import { compareStrings } from '../util/compare.ts';

export interface ShortestPathsOptions {
  includeAudit: boolean;
  max: number;
  /**
   * Return the shortest paths in non-decreasing count of audit relationships, relationship-id order among equals, so
   * the first `max` results are the routes with the fewest audit hops. Off, the paths come in relationship-id order
   * alone.
   */
  preferNonAudit?: boolean;
}

export function shortestPaths(doc: SchemaDocument, from: string, to: string, o: ShortestPathsOptions): Relationship[][] {
  if (from === to) return [];
  const rels = doc.analysis.relationships.filter((r) => (o.includeAudit || !r.audit) && r.from !== r.to);
  const adj = new Map<string, Array<{ node: string; rel: Relationship }>>();
  for (const r of rels) { adj.set(r.from, [...(adj.get(r.from) ?? []), { node: r.to, rel: r }]); adj.set(r.to, [...(adj.get(r.to) ?? []), { node: r.from, rel: r }]); }
  // BFS distances from the target
  const dist = new Map<string, number>([[to, 0]]); const queue = [to];
  while (queue.length) { const n = queue.shift()!; for (const e of adj.get(n) ?? []) if (!dist.has(e.node)) { dist.set(e.node, dist.get(n)! + 1); queue.push(e.node); } }
  if (!dist.has(from)) return [];
  // Edges of the shortest-path DAG: those that step one closer to the target.
  const closer = (node: string) => (adj.get(node) ?? []).filter((e) => dist.get(e.node) === dist.get(node)! - 1).sort((a, b) => compareStrings(a.rel.id, b.rel.id));
  const out: Relationship[][] = [];
  if (!o.preferNonAudit) {
    // DFS from source following strictly decreasing distance → enumerates all shortest paths deterministically
    const walk = (node: string, path: Relationship[]) => {
      if (out.length >= o.max) return;
      if (node === to) { out.push([...path]); return; }
      for (const e of closer(node)) { path.push(e.rel); walk(e.node, path); path.pop(); }
    };
    walk(from, []);
    return out;
  }
  // Fewest audit relationships on any shortest route from each node to the target. BFS set the distances in
  // non-decreasing order, so walking the map in insertion order settles every node after the nodes it steps to.
  const minAudit = new Map<string, number>();
  for (const node of dist.keys()) minAudit.set(node, node === to ? 0 : Math.min(...closer(node).map((e) => (e.rel.audit ? 1 : 0) + minAudit.get(e.node)!)));
  // One round per total audit count, lowest first; a round walks only the routes that can still end on exactly that
  // count, so every route of a cheaper count is out before any of a dearer one, in id order within the round.
  const cost = (e: { rel: Relationship }): number => (e.rel.audit ? 1 : 0);
  for (let k = minAudit.get(from)!; k <= dist.get(from)! && out.length < o.max; k++) {
    const walk = (node: string, spent: number, path: Relationship[]) => {
      if (out.length >= o.max) return;
      if (node === to) { if (spent === k) out.push([...path]); return; }
      for (const e of closer(node)) {
        if (spent + cost(e) + minAudit.get(e.node)! > k) continue;
        path.push(e.rel); walk(e.node, spent + cost(e), path); path.pop();
      }
    };
    walk(from, 0, []);
  }
  return out;
}
