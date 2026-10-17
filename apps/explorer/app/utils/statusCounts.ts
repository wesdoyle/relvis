import { neighborhood, partitionRoots, type SchemaDocument } from '@verdant/core/browser';
import type { FocusScene } from './focusLayout';

/** What the status strip reports for the view on screen: drawn tables, drawn relationships, and hidden tables it leaves out. */
export interface StatusCounts { tables: number; edges: number; hidden: number }

/**
 * Map counts, matching the tiles drawn: every relation except partitions (a partition is folded into its root's tile;
 * views are tiles too). Relationships are counted between drawn tiles, once per folded endpoint pair and column list
 * (the partitions of one parent carry copies of its foreign keys). `hidden` counts hidden ids that are tiles.
 */
export function mapCounts(doc: SchemaDocument, hidden: Set<string>, audit: boolean): StatusCounts {
  const roots = partitionRoots(doc.catalog);
  const tiles = new Set<string>(); let hiddenTiles = 0;
  for (const t of doc.catalog.tables) {
    if (roots.has(t.id)) continue;
    if (hidden.has(t.id)) hiddenTiles++; else tiles.add(t.id);
  }
  const fold = (id: string) => roots.get(id) ?? id;
  const seen = new Set<string>();
  for (const r of doc.analysis.relationships) {
    if (!audit && r.audit) continue;
    const from = fold(r.from), to = fold(r.to);
    if (!tiles.has(from) || !tiles.has(to)) continue;
    seen.add(JSON.stringify([from, r.fromColumns, to, r.toColumns]));
  }
  return { tables: tiles.size, edges: seen.size, hidden: hiddenTiles };
}

/** Focus counts: the scene's tables and its relationship edges (foreign keys and collapsed junctions; view and partition links are not relationships). */
export function focusCounts(scene: Pick<FocusScene, 'nodes' | 'edges'>, hidden: number): StatusCounts {
  return { tables: scene.nodes.length, edges: scene.edges.filter((e) => e.meta.kind === 'fk' || e.meta.kind === 'junction').length, hidden };
}

/**
 * Hidden tables the focus view leaves out: the hidden ids the same neighbourhood (same depth, cap and filters as the
 * view) would have included had nothing been hidden.
 */
export function hiddenNearby(doc: SchemaDocument, focus: string, depth: 1 | 2 | 3, hidden: Set<string>, o: { cap: number; includeAudit: boolean; collapseJunctions: boolean; includeViews: boolean }): number {
  if (!hidden.size) return 0;
  const nb = neighborhood(doc, focus, { depth, hidden: new Set(), ...o });
  return nb.tables.filter((id) => id !== focus && hidden.has(id)).length;
}
