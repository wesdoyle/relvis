import type { SchemaDocument } from '@flowerd/core/browser';
import type { MapScene } from './mapLayout';

/**
 * The computed map scene, kept in sessionStorage so a reload in the same tab skips both ELK passes. Keyed by the
 * catalog fingerprint plus a signature of the clusters (an analysis change, such as a new flowerd version naming
 * clusters differently, keeps the fingerprint). A stored scene is used only when it has exactly the document's
 * clusters and tables; anything unreadable is ignored, and unavailable storage only costs the cache.
 */
const PREFIX = 'flowerd:map-scene:v1:';

function session(): Storage | null {
  try { const s = window.sessionStorage; s.getItem('flowerd:probe'); return s; } catch { return null; }
}
/** FNV-1a over the cluster ids and their table lists. */
function signature(doc: SchemaDocument): string {
  let h = 0x811c9dc5;
  for (const c of doc.analysis.clusters) for (const ch of `${c.id}:${c.tables.join(',')};`) { h ^= ch.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}
export function mapSceneKey(doc: SchemaDocument): string | null {
  const fp = doc.catalog.database.fingerprint;
  return fp ? `${PREFIX}${fp}:${signature(doc)}` : null;
}

export function readMapScene(doc: SchemaDocument): MapScene | null {
  const key = mapSceneKey(doc); const s = session(); if (!key || !s) return null;
  try {
    const raw = s.getItem(key); if (!raw) return null;
    const scene = JSON.parse(raw) as MapScene;
    const clusters = new Map(doc.analysis.clusters.map((c) => [c.id, new Set(c.tables)]));
    const ok = Array.isArray(scene.clusters) && Array.isArray(scene.ribbons) && typeof scene.bounds?.width === 'number'
      && scene.clusters.every((c) => clusters.has(c.id) && Array.isArray(c.tiles) && Number.isFinite(c.x) && Number.isFinite(c.y) && c.tiles.every((t) => clusters.get(c.id)!.has(t.id)));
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
