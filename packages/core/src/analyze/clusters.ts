import louvainModule from 'graphology-communities-louvain';
import type { Analysis, Catalog, Cluster, Relationship } from '../model/types.ts';
import { buildFkGraph, type FkGraph } from './graph.ts';
import { resolveAnalyzeOptions, type AnalyzeOptions } from './options.ts';
import { compareStrings } from '../util/compare.ts';
import { partitionRoots } from '../model/partitions.ts';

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

/** Drops trailing `_<digits>` groups (`campaign_note_37` → `campaign_note`), unless nothing would be left. */
const stripNumericSuffix = (name: string) => name.replace(/(?:_\d+)+$/, '') || name;

/**
 * Spec §7 cluster name: the hub's name when the cluster contains a hub (`hubName`, its highest-degree hub); else the
 * longest common prefix shared by at least 60% of member names; else the most frequent leading name token if at least
 * 40% of members share it (ties: code-unit order); else the highest-degree member's name. Trailing numeric suffixes
 * are stripped from the result.
 */
export function clusterName(names: string[], topName: string, hubName?: string): string {
  if (hubName) return stripNumericSuffix(hubName);
  const prefix = commonPrefix(names);
  if (prefix) return stripNumericSuffix(prefix);
  const counts = new Map<string, number>();
  for (const n of names) { const tok = n.split('_')[0]!; if (tok && !/^\d+$/.test(tok)) counts.set(tok, (counts.get(tok) ?? 0) + 1); }
  const lead = [...counts].sort((a, b) => b[1] - a[1] || compareStrings(a[0], b[0]))[0];
  if (lead && names.length >= 2 && lead[1] >= Math.ceil(names.length * 0.4)) return lead[0];
  return stripNumericSuffix(topName);
}

const isViewKind = (k: string) => k === 'view' || k === 'materialized_view';

/**
 * Spec §7 clusters. Partitions are folded into their root parent (their FKs count as the parent's, they take no part
 * in Louvain or naming, and they join the parent's cluster at the end). Views and materialized views attach to the
 * same-schema cluster most of their view-dependency targets belong to (ties: smallest cluster id in code-unit order);
 * they are unlinked only when they reference nothing clustered.
 */
export function findClusters(catalog: Catalog, rels: Relationship[], hubs: Analysis['hubs'], options: AnalyzeOptions): { clusters: Cluster[]; tableCluster: Record<string, string> } {
  const o = resolveAnalyzeOptions(options);
  const clusters: Cluster[] = []; const tableCluster: Record<string, string> = {};
  const roots = partitionRoots(catalog);
  const fold = (id: string) => roots.get(id) ?? id;
  const folded = rels.map((r) => (roots.has(r.from) || roots.has(r.to) ? { ...r, from: fold(r.from), to: fold(r.to) } : r));
  const views = catalog.tables.filter((t) => isViewKind(t.kind));
  const viewIds = new Set(views.map((t) => t.id));
  const hubSet = new Set(hubs.map((h) => fold(h.table)));
  const degree = new Map<string, number>();
  for (const r of folded) { degree.set(r.from, (degree.get(r.from) ?? 0) + 1); degree.set(r.to, (degree.get(r.to) ?? 0) + 1); }
  const bySchema = new Map<string, string[]>();
  for (const t of [...catalog.tables].sort((a, b) => compareStrings(a.id, b.id))) bySchema.set(t.schema, [...(bySchema.get(t.schema) ?? []), t.id]);
  const unlinkedBySchema = new Map<string, string[]>();
  const add = (cluster: Cluster, id: string) => { cluster.tables.push(id); tableCluster[id] = cluster.id; };

  for (const [schema, ids] of [...bySchema].sort((a, b) => compareStrings(a[0], b[0]))) {
    // partitions fold into their parent, so they do not count towards the schema size
    if (ids.filter((id) => !roots.has(id)).length <= o.clusterMinSchemaSize) {
      const cluster: Cluster = { id: schema, schema, name: schema, tables: [] };
      for (const id of ids) if (!roots.has(id)) add(cluster, id);
      clusters.push(cluster); continue;
    }
    // Louvain runs over base tables only: partitions are folded into their parent, views attach afterwards.
    const core = ids.filter((id) => !roots.has(id) && !viewIds.has(id));
    const nonHub = core.filter((id) => !hubSet.has(id));
    const excluded = nonHub.length > 0 ? hubSet : new Set<string>();
    const g = buildFkGraph(core, folded, { excludeAudit: true, excludeTables: excluded });
    const communities = g.order > 0 ? louvain(g, { rng: seeded(42), resolution: o.clusterResolution, getEdgeWeight: 'weight' }) : {};
    const groups = new Map<number, string[]>();
    for (const id of nonHub.length > 0 ? nonHub : core) { const c = communities[id] ?? -1; groups.set(c, [...(groups.get(c) ?? []), id]); }
    // tables with no edge in the reduced graph (hub-only or audit-only tables) are attached later over the full graph
    const pending: string[] = [...core.filter((id) => excluded.has(id))];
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
    const full = buildFkGraph(core, folded);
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
    unlinkedBySchema.set(schema, left);
    const used = new Set<string>(); const usedNames = new Set<string>();
    for (const members of groupList) {
      members.sort(compareStrings);
      const names = members.map((id) => id.slice(schema.length + 1));
      const byDegree = [...members].sort((a, b) => (degree.get(b) ?? 0) - (degree.get(a) ?? 0) || compareStrings(a, b));
      const top = byDegree[0]!;
      const hub = members.filter((m) => hubSet.has(m)).sort((a, b) => (degree.get(b) ?? 0) - (degree.get(a) ?? 0) || compareStrings(a, b))[0];
      const base = clusterName(names, top.slice(schema.length + 1), hub?.slice(schema.length + 1));
      let id = `${schema}:${slug(base)}`; let n = 2;
      while (used.has(id)) { id = `${schema}:${slug(base)}-${n++}`; }
      used.add(id);
      // Two clusters of one schema can derive the same name (two `invoice` communities); the later one is told apart by its
      // highest-degree member whose name is not the shared name itself, so the map and rail never show the same label twice
      // in a schema. Ids keep the `-2` form.
      const name = uniqueClusterName(base, byDegree.map((x) => x.slice(schema.length + 1)), usedNames);
      usedNames.add(name);
      const cluster: Cluster = { id, schema, name, tables: [] };
      for (const m of members) add(cluster, m);
      clusters.push(cluster);
    }
  }

  // Views in Louvain-clustered schemas: attach by their dependencies; repeat so views over views follow their targets.
  const byId = new Map(clusters.map((k) => [k.id, k]));
  const depsOf = new Map<string, string[]>();
  for (const d of catalog.viewDependencies) depsOf.set(d.view, [...(depsOf.get(d.view) ?? []), fold(d.references)]);
  let waiting = views.filter((v) => tableCluster[v.id] === undefined);
  for (let progress = true; progress && waiting.length > 0;) {
    progress = false;
    const next: typeof waiting = [];
    for (const v of waiting) {
      const counts = new Map<string, number>();
      for (const t of depsOf.get(v.id) ?? []) { const k = tableCluster[t]; if (k !== undefined && byId.get(k)!.schema === v.schema) counts.set(k, (counts.get(k) ?? 0) + 1); }
      const best = [...counts].sort((a, b) => b[1] - a[1] || compareStrings(a[0], b[0]))[0];
      if (best) { add(byId.get(best[0])!, v.id); progress = true; } else next.push(v);
    }
    waiting = next;
  }
  for (const v of waiting) unlinkedBySchema.set(v.schema, [...(unlinkedBySchema.get(v.schema) ?? []), v.id]);
  for (const [schema, unlinked] of unlinkedBySchema) {
    if (!unlinked.length) continue;
    const cluster: Cluster = { id: `${schema}:unlinked`, schema, name: 'unlinked', tables: [] };
    for (const m of unlinked) add(cluster, m);
    clusters.push(cluster); byId.set(cluster.id, cluster);
  }
  // Partitions join their root parent's cluster.
  for (const [p, root] of roots) add(byId.get(tableCluster[root]!)!, p);
  for (const k of clusters) k.tables.sort(compareStrings);
  return { clusters: clusters.sort((a, b) => compareStrings(a.id, b.id)), tableCluster };
}

/**
 * A display name not in `used`: `base` itself, else `base (<member>)` for the first member (highest degree first) whose
 * name differs from `base` and gives a free label, else `base (2)`, `base (3)`, ... when no member name helps (a group
 * whose only members carry the shared name).
 */
export function uniqueClusterName(base: string, membersByDegree: string[], used: ReadonlySet<string>): string {
  if (!used.has(base)) return base;
  for (const m of membersByDegree) { const n = `${base} (${m})`; if (m !== base && !used.has(n)) return n; }
  for (let i = 2; ; i++) { const n = `${base} (${i})`; if (!used.has(n)) return n; }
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
