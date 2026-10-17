import type { Catalog } from './types.ts';

/**
 * Top-most ancestor for every partition whose parent is in the catalog: relations of kind `partition`, and
 * sub-partitioned children (kind `partitioned` with `partitionOf` set). Chains are followed to the root, so partitions
 * of partitions fold to the top; a cycle stops at the last relation not yet visited. Browser-safe.
 */
export function partitionRoots(catalog: Pick<Catalog, 'tables'>): Map<string, string> {
  const ids = new Set(catalog.tables.map((t) => t.id));
  const parent = new Map(catalog.tables
    .filter((t) => (t.kind === 'partition' || t.kind === 'partitioned') && t.partitionOf && ids.has(t.partitionOf))
    .map((t) => [t.id, t.partitionOf!]));
  const out = new Map<string, string>();
  for (const id of parent.keys()) {
    let root = id; const seen = new Set([id]);
    for (let p = parent.get(root); p !== undefined && !seen.has(p); p = parent.get(root)) { root = p; seen.add(p); }
    out.set(id, root);
  }
  return out;
}
