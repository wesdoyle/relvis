import { UndirectedGraph } from 'graphology';
import type { Relationship } from '../model/types.ts';
import { compareStrings } from '../util/compare.ts';

export type FkGraph = UndirectedGraph<Record<string, never>, { weight: number; rels: Relationship[] }>;

export function buildFkGraph(tableIds: string[], rels: Relationship[], opts: { excludeAudit?: boolean; excludeTables?: Set<string> } = {}): FkGraph {
  const g: FkGraph = new UndirectedGraph();
  for (const id of [...tableIds].sort(compareStrings)) if (!opts.excludeTables?.has(id)) g.addNode(id);
  for (const r of rels) {
    if (opts.excludeAudit && r.audit) continue;
    if (r.from === r.to || !g.hasNode(r.from) || !g.hasNode(r.to)) continue;
    const e = g.edge(r.from, r.to);
    if (e) { g.updateEdgeAttribute(e, 'weight', (w) => (w ?? 0) + 1); g.getEdgeAttribute(e, 'rels').push(r); }
    else g.addEdge(r.from, r.to, { weight: 1, rels: [r] });
  }
  return g;
}
