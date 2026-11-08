import type { Cluster, Finding, SchemaDocument, Table } from '../model/types.ts';
import { partitionRoots } from '../model/partitions.ts';
import { compareFindings } from '../findings/format.ts';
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

/** How an answer marks a table the schema filter left out of the catalog: an FK target it only knows by id. */
export const EXTERNAL = ' (outside the extracted schemas)';

export const tableById = (doc: SchemaDocument): Map<string, Table> => new Map(doc.catalog.tables.map((t) => [t.id, t]));

/** Importance order, highest first; ties break on id so the order is the same in every run. */
export const byImportance = (doc: SchemaDocument) => (a: string, b: string): number =>
  (doc.analysis.importance[b] ?? 0) - (doc.analysis.importance[a] ?? 0) || compareStrings(a, b);

/** A cluster's members with partitions folded away: the relations the explorer map draws for it. */
export function clusterMembers(doc: SchemaDocument, c: Cluster, parts = partitionRoots(doc.catalog)): string[] {
  return c.tables.filter((t) => !parts.has(t));
}

/**
 * The table a cluster is led by. A member listed in `analysis.hubs` is its hub (the one with the most inbound
 * relationships when there are several, ties by id); a cluster without one is led by its most important member, which
 * the answer must not call a hub. Analysis names a cluster after its hub of highest total degree, so the two agree
 * whenever a cluster holds a single hub. A partition is never chosen, and a cluster with no members left after folding
 * has no lead.
 */
export function hubOf(doc: SchemaDocument, c: Cluster, parts = partitionRoots(doc.catalog)): { table: string; isHub: boolean } | null {
  const members = clusterMembers(doc, c, parts);
  const hubs = new Map(doc.analysis.hubs.map((h) => [h.table, h.inbound]));
  const hub = members.filter((t) => hubs.has(t)).sort((a, b) => hubs.get(b)! - hubs.get(a)! || compareStrings(a, b))[0];
  if (hub) return { table: hub, isHub: true };
  const top = members.sort(byImportance(doc))[0];
  return top === undefined ? null : { table: top, isHub: false };
}

/** Clusters in importance order: summed importance of their folded members, then id. */
export function clusterRank(doc: SchemaDocument, parts = partitionRoots(doc.catalog)): Cluster[] {
  // Members are added in id order: float addition is order-sensitive, and near-tied clusters must not swap places
  // because the document listed a cluster's tables differently.
  const score = new Map(doc.analysis.clusters.map((c) => [
    c.id,
    clusterMembers(doc, c, parts).sort(compareStrings).reduce((s, t) => s + (doc.analysis.importance[t] ?? 0), 0),
  ]));
  return [...doc.analysis.clusters].sort((a, b) => score.get(b.id)! - score.get(a.id)! || compareStrings(a.id, b.id));
}

/** Sum of the known values, or null when none is known, so a schema-only document is not reported as empty. */
export const sumKnown = (values: (number | null)[]): number | null => {
  const known = values.filter((v) => v !== null);
  return known.length ? known.reduce((s, v) => s + v, 0) : null;
};

/**
 * Rows and bytes of a table with its partitions folded in, and the partitions themselves. Partitions are grouped under
 * the root they fold to, whichever cluster analysis put them in, so a root's data is reported with the root.
 */
export function foldedSizes(doc: SchemaDocument, parts = partitionRoots(doc.catalog)): {
  partitionsOf: (id: string) => Table[];
  rowsOf: (t: Table) => number | null;
  bytesOf: (t: Table) => number | null;
} {
  const byRoot = new Map<string, Table[]>();
  for (const t of doc.catalog.tables) {
    const root = parts.get(t.id);
    if (root) byRoot.set(root, [...(byRoot.get(root) ?? []), t]);
  }
  const partitionsOf = (id: string): Table[] => byRoot.get(id) ?? [];
  return {
    partitionsOf,
    // A partitioned root's own estimate is unknown or, on PostgreSQL 13 and older, zero, so the larger of it and the
    // sum over its leaves is used. Only leaves are added: a sub-partitioned level can carry an estimate that already
    // covers the leaves under it.
    rowsOf: (t) => {
      const leaves = sumKnown(partitionsOf(t.id).filter((p) => p.kind === 'partition').map((p) => p.rowEstimate));
      return t.rowEstimate === null ? leaves : leaves === null ? t.rowEstimate : Math.max(t.rowEstimate, leaves);
    },
    // A partitioned relation holds no storage itself, so sizes add up across the root and everything under it.
    bytesOf: (t) => sumKnown([t.sizeBytes, ...partitionsOf(t.id).map((p) => p.sizeBytes)]),
  };
}

/**
 * How an answer names each of a set of tables in its join lines: the bare table name, unless two tables of the set
 * share it across schemas, which keep their full id. A table outside the extracted schemas (an FK target the schema
 * filter left out) is not in the catalog and keeps its full id, and does not make a name of the catalog's ambiguous.
 */
export function shortNames(tables: Map<string, Table>, ids: Iterable<string>): (id: string) => string {
  const nameCount = new Map<string, number>();
  for (const x of new Set(ids)) {
    const name = tables.get(x)?.name;
    if (name !== undefined) nameCount.set(name, (nameCount.get(name) ?? 0) + 1);
  }
  return (x) => {
    const name = tables.get(x)?.name;
    return name !== undefined && nameCount.get(name) === 1 ? name : x;
  };
}

/**
 * The findings about a table, in the order the explorer's findings panel lists them. A finding on a partition or one
 * of its indexes belongs to the root the partition folds to. Two findings on one subject can tie on severity and
 * confidence, so the finding id settles the order.
 */
export function findingsFor(doc: SchemaDocument, table: string, parts = partitionRoots(doc.catalog)): Finding[] {
  return doc.analysis.findings
    .filter((f) => (parts.get(f.subject.table) ?? f.subject.table) === table)
    .sort((a, b) => compareFindings(a, b) || compareStrings(a.id, b.id));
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
