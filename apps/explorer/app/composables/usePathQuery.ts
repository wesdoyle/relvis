import { partitionRoots, shortestPaths, type Relationship, type SchemaDocument } from '@flowerd/core/browser';
import type { ViewState } from '~/utils/viewState';

export interface PathResult { endpoints: [string, string] | null; paths: Relationship[][]; chosen: Relationship[] | null; pathTables: Set<string>; pathEdges: Set<string> }

/**
 * Up to 5 shortest FK paths between two tables, in terms of partition roots (as the focus view draws them): a partition's
 * relationships count as its root's, deduplicated by endpoints and columns with the first relationship's id kept, so
 * edge ids match the focus scene. `pi` is clamped to the available paths.
 */
export function computePaths(doc: SchemaDocument, path: [string, string] | null, pi: number, includeAudit: boolean): PathResult {
  const none: PathResult = { endpoints: null, paths: [], chosen: null, pathTables: new Set(), pathEdges: new Set() };
  if (!path) return none;
  const roots = partitionRoots(doc.catalog);
  const fold = (id: string) => roots.get(id) ?? id;
  const endpoints: [string, string] = [fold(path[0]), fold(path[1])];
  const seen = new Set<string>(); const relationships: Relationship[] = [];
  for (const r of doc.analysis.relationships) {
    if (!includeAudit && r.audit) continue;
    const from = fold(r.from), to = fold(r.to);
    const key = JSON.stringify([from, r.fromColumns, to, r.toColumns]);
    if (seen.has(key)) continue;
    seen.add(key);
    relationships.push(from === r.from && to === r.to ? r : { ...r, from, to });
  }
  const paths = shortestPaths({ ...doc, analysis: { ...doc.analysis, relationships } }, endpoints[0], endpoints[1], { includeAudit, max: 5 });
  const chosen = paths.length ? paths[Math.min(pi, paths.length - 1)]! : null;
  const pathTables = new Set<string>(); const pathEdges = new Set<string>();
  if (chosen) { pathTables.add(endpoints[0]); for (const r of chosen) { pathTables.add(r.from); pathTables.add(r.to); pathEdges.add(r.id); } }
  return { endpoints, paths, chosen, pathTables, pathEdges };
}

export function usePathQuery(doc: Ref<SchemaDocument | null>, state: ComputedRef<ViewState>) {
  const r = computed(() => doc.value ? computePaths(doc.value, state.value.path, state.value.pi, state.value.audit) : computePaths({} as SchemaDocument, null, 0, true));
  return { endpoints: computed(() => r.value.endpoints), paths: computed(() => r.value.paths), chosen: computed(() => r.value.chosen), pathTables: computed(() => r.value.pathTables), pathEdges: computed(() => r.value.pathEdges) };
}
