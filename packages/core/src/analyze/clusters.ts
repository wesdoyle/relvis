import louvainModule from 'graphology-communities-louvain';
import type { Analysis, Catalog, Cluster, Relationship } from '../model/types.ts';
import { buildFkGraph, type FkGraph } from './graph.ts';
import { resolveAnalyzeOptions, type AnalyzeOptions } from './options.ts';
import { compareStrings } from '../util/compare.ts';

// The package ships CJS typings that NodeNext resolves as a namespace; the runtime default export is the function.
const louvain = louvainModule as unknown as (g: FkGraph, o: { rng: () => number; resolution: number; getEdgeWeight: string }) => Record<string, number>;

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Longest underscore-delimited prefix shared by at least 60% of names, else null. */
export function commonPrefix(names: string[]): string | null {
  if (names.length < 2) return null;
  const counts = new Map<string, number>();
  for (const n of names) { const parts = n.split('_'); for (let i = 1; i < parts.length; i++) { const p = parts.slice(0, i).join('_'); counts.set(p, (counts.get(p) ?? 0) + 1); } }
  const ok = [...counts].filter(([, c]) => c >= Math.ceil(names.length * 0.6)).sort((a, b) => b[0].length - a[0].length || compareStrings(a[0], b[0]));
  return ok[0]?.[0] ?? null;
}

export function findClusters(catalog: Catalog, rels: Relationship[], hubs: Analysis['hubs'], options: AnalyzeOptions): { clusters: Cluster[]; tableCluster: Record<string, string> } {
  const o = resolveAnalyzeOptions(options);
  const clusters: Cluster[] = []; const tableCluster: Record<string, string> = {};
  const hubSet = new Set(hubs.map((h) => h.table));
  const degree = new Map<string, number>();
  for (const r of rels) { degree.set(r.from, (degree.get(r.from) ?? 0) + 1); degree.set(r.to, (degree.get(r.to) ?? 0) + 1); }
  const bySchema = new Map<string, string[]>();
  for (const t of [...catalog.tables].sort((a, b) => compareStrings(a.id, b.id))) bySchema.set(t.schema, [...(bySchema.get(t.schema) ?? []), t.id]);

  for (const [schema, ids] of [...bySchema].sort((a, b) => compareStrings(a[0], b[0]))) {
    if (ids.length <= o.clusterMinSchemaSize) { clusters.push({ id: schema, schema, name: schema, tables: ids }); for (const id of ids) tableCluster[id] = schema; continue; }
    const nonHub = ids.filter((id) => !hubSet.has(id));
    const excluded = nonHub.length > 0 ? hubSet : new Set<string>();
    const g = buildFkGraph(ids, rels, { excludeAudit: true, excludeTables: excluded });
    const communities = g.order > 0 ? louvain(g, { rng: seeded(42), resolution: o.clusterResolution, getEdgeWeight: 'weight' }) : {};
    const groups = new Map<number, string[]>();
    for (const id of nonHub.length > 0 ? nonHub : ids) { const c = communities[id] ?? -1; groups.set(c, [...(groups.get(c) ?? []), id]); }
    // tables with no edge in the reduced graph (hub-only or audit-only tables) are attached later over the full graph
    const pending: string[] = [...ids.filter((id) => excluded.has(id))];
    const unlinked: string[] = [];
    let groupList = [...groups.values()].map((members) => members.filter((m) => { if (g.hasNode(m) && g.degree(m) === 0) { pending.push(m); return false; } return true; })).filter((m) => m.length > 0);
    // merge tiny groups into the neighbouring group they share the most edges with
    const edgesBetween = (a: string[], b: string[]) => { const sb = new Set(b); let n = 0; for (const x of a) g.forEachNeighbor(x, (y) => { if (sb.has(y)) n++; }); return n; };
    let changed = true;
    while (changed) {
      changed = false;
      groupList.sort((a, b) => a.length - b.length || compareStrings(a[0]!, b[0]!));
      const small = groupList.find((m) => m.length < o.clusterMinSize);
      if (!small || groupList.length === 1) break;
      const others = groupList.filter((m) => m !== small);
      const best = others.map((m) => [edgesBetween(small, m), m] as const).sort((a, b) => b[0] - a[0] || a[1].length - b[1].length)[0]!;
      best[1].push(...small); groupList = others; changed = true;
    }
    // attach hubs and reduced-graph-isolated tables to the group they have the most edges to (audit edges count here);
    // repeat so tables whose only neighbour is a not-yet-attached hub follow it. Unlinked only when no edge reaches a group.
    const full = buildFkGraph(ids, rels);
    let left = pending.sort(compareStrings);
    for (let progress = true; progress && left.length > 0;) {
      progress = false;
      const next: string[] = [];
      for (const h of left) {
        const best = groupList.map((m) => [edgesBetween2(full, h, m), m] as const).sort((x, y) => y[0] - x[0] || x[1].length - y[1].length)[0];
        if (best && best[0] > 0) { best[1].push(h); progress = true; } else next.push(h);
      }
      left = next;
    }
    unlinked.push(...left);
    const used = new Set<string>();
    for (const members of groupList) {
      members.sort(compareStrings);
      const names = members.map((id) => id.slice(schema.length + 1));
      const top = [...members].sort((a, b) => (degree.get(b) ?? 0) - (degree.get(a) ?? 0) || compareStrings(a, b))[0]!;
      const name = commonPrefix(names) ?? top.slice(schema.length + 1);
      let id = `${schema}:${slug(name)}`; let n = 2;
      while (used.has(id)) { id = `${schema}:${slug(name)}-${n++}`; }
      used.add(id);
      clusters.push({ id, schema, name, tables: members }); for (const m of members) tableCluster[m] = id;
    }
    if (unlinked.length) { const id = `${schema}:unlinked`; clusters.push({ id, schema, name: 'unlinked', tables: unlinked.sort(compareStrings) }); for (const m of unlinked) tableCluster[m] = id; }
  }
  return { clusters: clusters.sort((a, b) => compareStrings(a.id, b.id)), tableCluster };
}

function edgesBetween2(g: ReturnType<typeof buildFkGraph>, node: string, members: string[]): number {
  const s = new Set(members); let n = 0;
  if (g.hasNode(node)) g.forEachNeighbor(node, (y) => { if (s.has(y)) n += g.getEdgeAttribute(g.edge(node, y)!, 'weight'); });
  return n;
}

/** Deterministic PRNG (mulberry32) so Louvain output is stable across runs. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export function clusterEdges(rels: Relationship[], tableCluster: Record<string, string>): Analysis['clusterEdges'] {
  const m = new Map<string, { from: string; to: string; count: number; auditCount: number }>();
  for (const r of rels) {
    const a = tableCluster[r.from]; const b = tableCluster[r.to];
    if (!a || !b || a === b) continue;
    const [from, to] = a < b ? [a, b] : [b, a];
    const key = `${from}|${to}`;
    const e = m.get(key) ?? { from, to, count: 0, auditCount: 0 };
    e.count++; if (r.audit) e.auditCount++; m.set(key, e);
  }
  return [...m.values()].sort((x, y) => compareStrings(x.from, y.from) || compareStrings(x.to, y.to));
}
