import { partitionRoots, type SchemaDocument } from '@flowerd/core/browser';
import { buildMapGraph, type MapScene } from './mapLayout';

/**
 * The computed map scene, kept in sessionStorage so a reload in the same tab skips both ELK passes. The key covers
 * everything the scene is computed from, since the catalog fingerprint alone does not: an analysis change (cluster
 * names, importance from row estimates, cluster edge counts from the audit patterns) keeps the fingerprint, and so does
 * a new flowerd version with different layout code. A stored scene is used only when it has exactly the document's
 * clusters and tiles; anything unreadable is ignored, and unavailable storage only costs the cache.
 */
const PREFIX = 'flowerd:map-scene:v2:';
/** Bump when the map layout code changes what it computes from the same input. */
const MAP_LAYOUT_REVISION = 1;
declare const __FLOWERD_VERSION__: string | undefined;
/** The explorer version (injected at build time) and the layout revision. */
export const LAYOUT_VERSION = `${typeof __FLOWERD_VERSION__ === 'string' ? __FLOWERD_VERSION__ : 'dev'}.${MAP_LAYOUT_REVISION}`;

function session(): Storage | null {
  try { const s = window.sessionStorage; s.getItem('flowerd:probe'); return s; } catch { return null; }
}
/** Two independent 32-bit FNV-1a hashes of a string, as one base-36 token. */
function hash(text: string): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193) >>> 0; b = Math.imul(b ^ c, 0x01000193) >>> 0; b = (b ^ (b >>> 15)) >>> 0; }
  return a.toString(36) + b.toString(36);
}
/**
 * What `buildMapGraph` and `applyMapLayout` read: the cluster graph (per-cluster tile order and sizes, cluster edges),
 * cluster names, each tile's name, kind, partition count and importance, and the cluster edge counts drawn as ribbons.
 */
function mapInputs(doc: SchemaDocument): string {
  const { graph, tiles } = buildMapGraph(doc);
  const tables = new Map(doc.catalog.tables.map((t) => [t.id, t]));
  const partitions = new Map<string, number>();
  for (const root of partitionRoots(doc.catalog).values()) partitions.set(root, (partitions.get(root) ?? 0) + 1);
  return JSON.stringify([
    (graph.children ?? []).map((c) => [c.id, c.width, c.height]), (graph.edges ?? []).map((e) => e.id),
    [...tiles].map(([c, ts]) => [c, ts.map((t) => { const tb = tables.get(t.id); return [t.id, t.x, t.y, tb?.name, tb?.kind, partitions.get(t.id) ?? 0, doc.analysis.importance[t.id] ?? 0]; })]),
    doc.analysis.clusters.map((c) => [c.id, c.name, c.schema]),
    doc.analysis.clusterEdges.map((e) => [e.from, e.to, e.count, e.auditCount]),
  ]);
}
const keys = new WeakMap<SchemaDocument, Map<string, string>>();
/** The cache key for a document's map scene: fingerprint, a hash of the layout inputs, and the layout version. Null without a fingerprint. */
export function mapSceneKey(doc: SchemaDocument, version = LAYOUT_VERSION): string | null {
  const fp = doc.catalog.database.fingerprint; if (!fp) return null;
  let perDoc = keys.get(doc); if (!perDoc) { perDoc = new Map(); keys.set(doc, perDoc); }
  let k = perDoc.get(version);
  if (!k) { k = `${PREFIX}${fp}:${hash(mapInputs(doc))}:${version}`; perDoc.set(version, k); }
  return k;
}

export function readMapScene(doc: SchemaDocument): MapScene | null {
  const key = mapSceneKey(doc); const s = session(); if (!key || !s) return null;
  try {
    const raw = s.getItem(key); if (!raw) return null;
    const scene = JSON.parse(raw) as MapScene;
    // Exactly the clusters and tiles the layout would produce: same cluster ids, and per cluster the same tile ids.
    const { tiles } = buildMapGraph(doc);
    const ok = Array.isArray(scene.clusters) && Array.isArray(scene.ribbons) && typeof scene.bounds?.width === 'number'
      && scene.clusters.length === tiles.size
      && scene.clusters.every((c) => {
        const want = tiles.get(c.id);
        return !!want && Array.isArray(c.tiles) && Number.isFinite(c.x) && Number.isFinite(c.y) && c.tiles.length === want.length && c.tiles.every((t, i) => t.id === want[i]!.id);
      });
    return ok ? scene : null;
  } catch { return null; }
}

export function writeMapScene(doc: SchemaDocument, scene: MapScene): void {
  const key = mapSceneKey(doc); const s = session(); if (!key || !s) return;
  try {
    // One map per tab is enough: drop scenes of other documents first.
    for (let i = s.length - 1; i >= 0; i--) { const k = s.key(i); if (k?.startsWith(PREFIX) && k !== key) s.removeItem(k); }
    s.setItem(key, JSON.stringify(scene));
  } catch { /* quota or blocked: the cache is only an optimisation */ }
}
