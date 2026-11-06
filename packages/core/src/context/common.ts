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

/** Inbound declared relationships per table (self-references excluded). */
export function inbound(doc: SchemaDocument): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of doc.analysis.relationships) if (r.from !== r.to) m.set(r.to, (m.get(r.to) ?? 0) + 1);
  return m;
}

/** The cluster's hub: most inbound relationships, then importance, then id. */
export function hubOf(doc: SchemaDocument, c: Cluster, inb = inbound(doc)): string {
  const cmp = byImportance(doc);
  return [...c.tables].sort((a, b) => (inb.get(b) ?? 0) - (inb.get(a) ?? 0) || cmp(a, b))[0] ?? c.id;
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
