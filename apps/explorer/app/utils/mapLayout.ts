import type { SchemaDocument, TableKind } from '@flowerd/core/browser';
import type { ElkNode, LayoutRequest, LayoutResult } from './layoutTypes';

export const TILE_W = 150, TILE_H = 26, TILE_GAP = 6, CLUSTER_PAD = 16, CLUSTER_HEADER = 30;
/** Minimum clear space between two cluster rectangles after layout. */
export const CLUSTER_GAP = 48;
/** Characters that fit in a tile label at 11.5px Inter, after the stripe and padding. */
export const TILE_LABEL_CHARS = 21;

export interface MapTile { id: string; name: string; kind: TableKind; partitions: number; x: number; y: number; importance: number }
export interface MapCluster { id: string; name: string; schema: string; x: number; y: number; width: number; height: number; tiles: MapTile[] }
export interface MapRibbon { from: string; to: string; count: number; auditCount: number; x1: number; y1: number; x2: number; y2: number }
export interface MapScene { clusters: MapCluster[]; ribbons: MapRibbon[]; bounds: { x: number; y: number; width: number; height: number } }
type TileOffsets = Map<string, Array<{ id: string; x: number; y: number }>>;

/**
 * Tables drawn as tiles: every relation except partitions. A relation is folded when it is a partition (kind
 * `partition`, or a sub-partitioned `partitioned` child) of a parent in the catalog; the chain of `partitionOf` links
 * is followed to the root, whose tile counts every descendant partition (intermediate and leaf). The analysis
 * already places partitions in their root's cluster.
 */
function tileTables(doc: SchemaDocument): { shown: Set<string>; partitions: Map<string, number> } {
  const byId = new Map(doc.catalog.tables.map((t) => [t.id, t]));
  const folded = (t: { kind: TableKind; partitionOf: string | null }) => (t.kind === 'partition' || t.kind === 'partitioned') && !!t.partitionOf && byId.has(t.partitionOf);
  const partitions = new Map<string, number>(); const shown = new Set<string>();
  for (const t of doc.catalog.tables) {
    if (!folded(t)) { shown.add(t.id); continue; }
    let root = byId.get(t.partitionOf!)!; const seen = new Set([t.id]);
    while (folded(root) && !seen.has(root.id)) { seen.add(root.id); root = byId.get(root.partitionOf!)!; }
    partitions.set(root.id, (partitions.get(root.id) ?? 0) + 1);
  }
  return { shown, partitions };
}

export function buildMapGraph(doc: SchemaDocument): { graph: ElkNode; tiles: TileOffsets } {
  const { shown } = tileTables(doc);
  const tiles: TileOffsets = new Map();
  const children: ElkNode[] = [];
  for (const c of doc.analysis.clusters) {
    const ordered = c.tables.filter((t) => shown.has(t))
      .sort((a, b) => (doc.analysis.importance[b] ?? 0) - (doc.analysis.importance[a] ?? 0) || a.localeCompare(b));
    if (!ordered.length) continue; // e.g. a schema whose only relations are partitions of another schema's parent
    const cols = Math.max(1, Math.ceil(Math.sqrt(ordered.length * 0.6)));
    const rows = Math.ceil(ordered.length / cols);
    tiles.set(c.id, ordered.map((id, i) => ({ id, x: CLUSTER_PAD + (i % cols) * (TILE_W + TILE_GAP), y: CLUSTER_HEADER + CLUSTER_PAD + Math.floor(i / cols) * (TILE_H + TILE_GAP) })));
    children.push({ id: c.id, width: CLUSTER_PAD * 2 + cols * (TILE_W + TILE_GAP) - TILE_GAP, height: CLUSTER_HEADER + CLUSTER_PAD * 2 + rows * (TILE_H + TILE_GAP) - TILE_GAP });
  }
  const edges = doc.analysis.clusterEdges.filter((e) => tiles.has(e.from) && tiles.has(e.to))
    .map((e) => ({ id: `${e.from}|${e.to}`, sources: [e.from], targets: [e.to] }));
  return { graph: { id: 'map', layoutOptions: { 'elk.algorithm': 'org.eclipse.elk.stress', 'elk.stress.desiredEdgeLength': '320', 'elk.spacing.nodeNode': String(CLUSTER_GAP) }, children, edges }, tiles };
}

/** Second pass: ELK's SPOrE overlap removal grows the stress layout until clusters keep CLUSTER_GAP apart. */
export function overlapPass(result: ElkNode): ElkNode {
  return { ...result, layoutOptions: { 'elk.algorithm': 'org.eclipse.elk.sporeOverlap', 'elk.spacing.nodeNode': String(CLUSTER_GAP) }, edges: (result.edges ?? []).map((e) => ({ id: e.id, sources: e.sources, targets: e.targets })) };
}

/**
 * Runs the map layout. Stress places related clusters near each other but treats them as points, so a second
 * pass removes the overlaps it leaves (applyMapLayout's `separate` is a final guard). A single cluster needs no
 * layout and sits at the origin.
 */
export async function layoutMap(graph: ElkNode, client: { layout: (r: LayoutRequest) => Promise<LayoutResult> }, id: string): Promise<{ graph: ElkNode; ms: number; fallback: boolean }> {
  if ((graph.children ?? []).length <= 1) return { graph: { ...graph, children: (graph.children ?? []).map((c) => ({ ...c, x: 0, y: 0 })) }, ms: 0, fallback: false };
  const first = await client.layout({ id, graph });
  if (first.fallback) return { graph: first.graph, ms: first.ms, fallback: true };
  const second = await client.layout({ id: `${id}|overlap`, graph: overlapPass(first.graph) });
  if (second.fallback) return { graph: first.graph, ms: first.ms, fallback: false };
  return { graph: second.graph, ms: first.ms + second.ms, fallback: false };
}

type Box = { x: number; y: number; width: number; height: number };

/**
 * Stress layout treats clusters as points, so large clusters can overlap. Push overlapping rectangles apart along the
 * axis of least overlap until every pair has at least `gap` clear space. Deterministic; cheap at a few hundred clusters.
 */
export function separate(boxes: Box[], gap = CLUSTER_GAP, maxIter = 200): void {
  for (let iter = 0; iter < maxIter; iter++) {
    let moved = false;
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!, b = boxes[j]!;
      const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) + gap;
      const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) + gap;
      if (ox <= 0 || oy <= 0) continue;
      moved = true;
      const acx = a.x + a.width / 2, bcx = b.x + b.width / 2, acy = a.y + a.height / 2, bcy = b.y + b.height / 2;
      if (ox < oy) { const d = (acx < bcx || (acx === bcx && i < j) ? -1 : 1) * ox / 2; a.x += d; b.x -= d; }
      else { const d = (acy < bcy || (acy === bcy && i < j) ? -1 : 1) * oy / 2; a.y += d; b.y -= d; }
    }
    if (!moved) return;
  }
}

function clip(cx: number, cy: number, r: Box, tx: number, ty: number) {
  const dx = tx - cx, dy = ty - cy; if (!dx && !dy) return { x: cx, y: cy };
  const sx = dx ? (r.width / 2) / Math.abs(dx) : Infinity, sy = dy ? (r.height / 2) / Math.abs(dy) : Infinity; const s = Math.min(sx, sy, 1);
  return { x: cx + dx * s, y: cy + dy * s };
}

export function applyMapLayout(result: ElkNode, tiles: TileOffsets, doc: SchemaDocument): MapScene {
  const tables = new Map(doc.catalog.tables.map((t) => [t.id, t]));
  const { partitions } = tileTables(doc);
  const byId = new Map(doc.analysis.clusters.map((c) => [c.id, c]));
  const boxes = (result.children ?? []).filter((n) => byId.has(n.id)).map((n) => ({ id: n.id, x: n.x ?? 0, y: n.y ?? 0, width: n.width ?? 0, height: n.height ?? 0 }));
  separate(boxes);
  const clusters = boxes.map((b): MapCluster => {
    const c = byId.get(b.id)!;
    return { id: c.id, name: c.name, schema: c.schema, x: b.x, y: b.y, width: b.width, height: b.height,
      tiles: (tiles.get(c.id) ?? []).map((t) => { const tb = tables.get(t.id); return { id: t.id, name: tb?.name ?? t.id, kind: tb?.kind ?? 'table', partitions: partitions.get(t.id) ?? 0, x: b.x + t.x, y: b.y + t.y, importance: doc.analysis.importance[t.id] ?? 0 }; }) };
  });
  const rect = new Map(clusters.map((c) => [c.id, c]));
  const ribbons = doc.analysis.clusterEdges.flatMap((e) => {
    const a = rect.get(e.from), b = rect.get(e.to); if (!a || !b || a === b) return [];
    const ac = { x: a.x + a.width / 2, y: a.y + a.height / 2 }, bc = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    const p = clip(ac.x, ac.y, a, bc.x, bc.y), q = clip(bc.x, bc.y, b, ac.x, ac.y);
    return [{ ...e, x1: p.x, y1: p.y, x2: q.x, y2: q.y }];
  });
  if (!clusters.length) return { clusters, ribbons, bounds: { x: 0, y: 0, width: 1, height: 1 } };
  const x = Math.min(...clusters.map((c) => c.x)), y = Math.min(...clusters.map((c) => c.y));
  return { clusters, ribbons, bounds: { x, y, width: Math.max(...clusters.map((c) => c.x + c.width)) - x, height: Math.max(...clusters.map((c) => c.y + c.height)) - y } };
}

/** Shortens a label to `max` characters with a middle ellipsis, keeping both ends (suffixes like `_item_25` distinguish tables). */
export function fitLabel(name: string, max = TILE_LABEL_CHARS): string {
  if (name.length <= max) return name;
  const keep = max - 1, head = Math.ceil(keep / 2);
  return `${name.slice(0, head)}…${name.slice(name.length - (keep - head))}`;
}

/**
 * Clusters linked to at least a quarter of the map (and at least 8 clusters), such as a tenants or users cluster that
 * nearly every other cluster references. Their ribbons would cover the map, so the view draws them faintly.
 */
export function hubClusters(edges: Array<{ from: string; to: string }>, clusterCount: number): Set<string> {
  const degree = new Map<string, number>();
  for (const e of edges) { if (e.from === e.to) continue; degree.set(e.from, (degree.get(e.from) ?? 0) + 1); degree.set(e.to, (degree.get(e.to) ?? 0) + 1); }
  const threshold = Math.max(8, Math.ceil(clusterCount * 0.25));
  return new Set([...degree].filter(([, d]) => d >= threshold).map(([id]) => id));
}
