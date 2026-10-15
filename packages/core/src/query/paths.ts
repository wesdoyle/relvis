import type { Relationship, SchemaDocument } from '../model/types.ts';
import { compareStrings } from '../util/compare.ts';

export function shortestPaths(doc: SchemaDocument, from: string, to: string, o: { includeAudit: boolean; max: number }): Relationship[][] {
  if (from === to) return [];
  const rels = doc.analysis.relationships.filter((r) => (o.includeAudit || !r.audit) && r.from !== r.to);
  const adj = new Map<string, Array<{ node: string; rel: Relationship }>>();
  for (const r of rels) { adj.set(r.from, [...(adj.get(r.from) ?? []), { node: r.to, rel: r }]); adj.set(r.to, [...(adj.get(r.to) ?? []), { node: r.from, rel: r }]); }
  // BFS distances from the target
  const dist = new Map<string, number>([[to, 0]]); const queue = [to];
  while (queue.length) { const n = queue.shift()!; for (const e of adj.get(n) ?? []) if (!dist.has(e.node)) { dist.set(e.node, dist.get(n)! + 1); queue.push(e.node); } }
  if (!dist.has(from)) return [];
  // DFS from source following strictly decreasing distance → enumerates all shortest paths deterministically
  const out: Relationship[][] = [];
  const walk = (node: string, path: Relationship[]) => {
    if (out.length >= o.max) return;
    if (node === to) { out.push([...path]); return; }
    const d = dist.get(node)!;
    const next = (adj.get(node) ?? []).filter((e) => dist.get(e.node) === d - 1).sort((a, b) => compareStrings(a.rel.id, b.rel.id));
    for (const e of next) { path.push(e.rel); walk(e.node, path); path.pop(); }
  };
  walk(from, []);
  return out;
}
