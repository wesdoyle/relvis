import type { Cluster, SchemaDocument, Table } from '../model/types.ts';
import { partitionRoots } from '../model/partitions.ts';
import { compareStrings } from '../util/compare.ts';
import { ContextError } from './types.ts';

export const DEFAULT_BUDGETS = {
  overview: 800,
  focus: { 1: 500, 2: 1200, 3: 2500 } as Record<1 | 2 | 3, number>,
  path: 400,
  search: 300,
  findings: 600,
} as const;

export const isView = (t: Table): boolean => t.kind === 'view' || t.kind === 'materialized_view';

export const tableById = (doc: SchemaDocument): Map<string, Table> => new Map(doc.catalog.tables.map((t) => [t.id, t]));

/** Importance order, highest first; ties break on id so the order is the same in every run. */
export const byImportance = (doc: SchemaDocument) => (a: string, b: string): number =>
  (doc.analysis.importance[b] ?? 0) - (doc.analysis.importance[a] ?? 0) || compareStrings(a, b);

/**
 * The table a cluster is led by, mirroring how analysis names clusters: the member that is a hub (the one with the most
 * inbound relationships when there are several, ties by id) is the hub; a cluster without one is led by its most
 * important member, which the answer must not call a hub.
 */
export function hubOf(doc: SchemaDocument, c: Cluster): { table: string; isHub: boolean } {
  const hubs = new Map(doc.analysis.hubs.map((h) => [h.table, h.inbound]));
  const hub = c.tables.filter((t) => hubs.has(t)).sort((a, b) => hubs.get(b)! - hubs.get(a)! || compareStrings(a, b))[0];
  if (hub) return { table: hub, isHub: true };
  return { table: [...c.tables].sort(byImportance(doc))[0] ?? c.id, isHub: false };
}

/** Clusters in importance order: summed member importance, then id. */
export function clusterRank(doc: SchemaDocument): Cluster[] {
  const sum = (c: Cluster) => c.tables.reduce((s, t) => s + (doc.analysis.importance[t] ?? 0), 0);
  return [...doc.analysis.clusters].sort((a, b) => sum(b) - sum(a) || compareStrings(a.id, b.id));
}

/**
 * A table id as the agent typed it, resolved to the id the answer is about. Partitions fold to their root. An unknown
 * id raises ContextError with the nearest matches, which the caller fills from search.
 */
export function resolveTable(doc: SchemaDocument, id: string, nearest: (q: string) => string[]): { id: string; note: string | null } {
  const tables = tableById(doc);
  if (!tables.has(id)) throw new ContextError(`unknown table "${id}"`, 'unknown-table', nearest(id));
  const root = partitionRoots(doc.catalog).get(id);
  return root ? { id: root, note: `${id} is a partition of ${root}; showing the root` } : { id, note: null };
}
