import type { SchemaDocument, Table } from '../model/types.ts';
import { partitionRoots } from '../model/partitions.ts';
import { compareStrings } from '../util/compare.ts';
import { FINDING_RULE_ORDER } from '../findings/format.ts';
import { clusterMembers, clusterRank, hubOf, isView, tableById } from './common.ts';
import { fmtBytes, fmtCount } from './format.ts';
import { explorerLink } from './links.ts';
import type { ContextOptions, Draft, Item, Section } from './types.ts';

/** How many of a cluster's strongest edges to other clusters the cluster line carries as detail. */
const EDGES_PER_CLUSTER = 3;

/** Clusters kept whatever the budget: the overview exists to name them, so it never degrades to schemas and hubs alone. */
const MIN_CLUSTERS = 5;

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Sum of the known values, or null when none is known, so a schema-only document is not reported as empty. */
const sumKnown = (values: (number | null)[]): number | null => {
  const known = values.filter((v) => v !== null);
  return known.length ? known.reduce((s, v) => s + v, 0) : null;
};

/**
 * The whole-schema answer: schemas, clusters by importance, hubs, junctions and (when present) a findings summary.
 * Partitions are folded into their root everywhere, so counts match what the explorer map shows.
 */
export function overviewDraft(doc: SchemaDocument, o: ContextOptions): Draft {
  const tables = tableById(doc);
  const parts = partitionRoots(doc.catalog);
  const real = doc.catalog.tables.filter((t) => !parts.has(t.id));

  // Partitions are grouped under the root they fold to, whichever cluster analysis put them in, so a root's data is
  // reported with the root.
  const partitionsOf = new Map<string, Table[]>();
  for (const t of doc.catalog.tables) {
    const root = parts.get(t.id);
    if (root) partitionsOf.set(root, [...(partitionsOf.get(root) ?? []), t]);
  }
  // A partitioned root's own estimate is unknown or, on PostgreSQL 13 and older, zero, so the larger of it and the sum
  // over its leaves is used. Only leaves are added: a sub-partitioned level can carry an estimate that already covers
  // the leaves under it.
  const rowsOf = (t: Table): number | null => {
    const leaves = sumKnown((partitionsOf.get(t.id) ?? []).filter((p) => p.kind === 'partition').map((p) => p.rowEstimate));
    return t.rowEstimate === null ? leaves : leaves === null ? t.rowEstimate : Math.max(t.rowEstimate, leaves);
  };
  // A partitioned relation holds no storage itself, so sizes add up across the root and everything under it.
  const bytesOf = (t: Table): number | null => sumKnown([t.sizeBytes, ...(partitionsOf.get(t.id) ?? []).map((p) => p.sizeBytes)]);

  const schemas: Item[] = [...doc.catalog.schemas].sort((a, b) => compareStrings(a.name, b.name)).map((s) => {
    const mine = real.filter((t) => t.schema === s.name);
    const views = mine.filter(isView).length;
    const count = mine.length - views;
    return { text: `${s.name}: ${plural(count, 'table')}, ${plural(views, 'view')}`, data: { schema: s.name, tables: count, views } };
  });

  const clusters: Item[] = clusterRank(doc, parts).flatMap((c) => {
    const members = clusterMembers(doc, c, parts).map((t) => tables.get(t)).filter((t) => t !== undefined);
    const lead = hubOf(doc, c, parts);
    // A cluster left empty by folding (a schema holding only partitions of another schema's table) is not on the map either.
    if (!members.length || !lead) return [];
    const views = members.filter(isView).length;
    const count = members.length - views;
    const rows = sumKnown(members.map(rowsOf));
    const bytes = sumKnown(members.map(bytesOf));
    const edges = doc.analysis.clusterEdges
      .filter((e) => e.from === c.id || e.to === c.id)
      .sort((a, b) => b.count - a.count || compareStrings(a.from, b.from) || compareStrings(a.to, b.to))
      .slice(0, EDGES_PER_CLUSTER)
      .map((e) => `→ ${e.from === c.id ? e.to : e.from}: ${plural(e.count, 'relationship')}`);
    // The id is what the edge lines and the findings query refer to, so it is always shown.
    const label = c.name === c.id ? c.id : `${c.name} [${c.id}]`;
    const size = `${plural(count, 'table')}${views ? `, ${plural(views, 'view')}` : ''}`;
    return [{
      text: `${label} · ${lead.isHub ? 'hub' : 'top'} ${lead.table} · ${size} · ${rows === null ? 'rows ?' : `~${fmtCount(rows)} rows`} · ${bytes === null ? 'size ?' : fmtBytes(bytes)}`,
      ...(edges.length ? { detail: edges } : {}),
      data: { id: c.id, hub: lead.isHub ? lead.table : null, top: lead.table, tables: count, views, rows, bytes },
    }];
  });

  const hubs: Item[] = [...doc.analysis.hubs]
    .sort((a, b) => b.inbound - a.inbound || compareStrings(a.table, b.table))
    .map((h) => ({ text: `${h.table}: ${h.inbound} inbound`, data: { table: h.table, inbound: h.inbound } }));

  const junctions: Item[] = [...doc.analysis.junctions]
    .sort((a, b) => compareStrings(a.table, b.table))
    .map((j) => ({ text: `${j.table}: ${j.left} ↔ ${j.right}`, data: { table: j.table, left: j.left, right: j.right } }));

  const sections: Section[] = [
    { id: 'schemas', title: `Schemas (${schemas.length})`, items: schemas, noun: 'schemas' },
    { id: 'clusters', title: `Clusters (${clusters.length}, by importance)`, items: clusters, noun: 'clusters', min: MIN_CLUSTERS },
    { id: 'hubs', title: `Hubs (${hubs.length})`, items: hubs, noun: 'hubs' },
    { id: 'junctions', title: `Junction tables (${junctions.length})`, items: junctions, noun: 'junction tables' },
  ];

  const cleanup = doc.analysis.findings.filter((f) => f.category === 'cleanup');
  if (cleanup.length) {
    const byRule = new Map<string, { total: number; high: number; medium: number; low: number }>();
    for (const f of cleanup) {
      const n = byRule.get(f.rule) ?? { total: 0, high: 0, medium: 0, low: 0 };
      n.total++;
      n[f.severity]++;
      byRule.set(f.rule, n);
    }
    const ordered: string[] = FINDING_RULE_ORDER.filter((r) => byRule.has(r));
    // A rule the display order does not list is still counted in the title, so it is shown after the listed ones.
    const unlisted = [...byRule.keys()].filter((r) => !ordered.includes(r)).sort(compareStrings);
    sections.push({
      id: 'findings',
      title: `Cleanup findings (${cleanup.length})`,
      noun: 'rules',
      items: [...ordered, ...unlisted].map((rule) => {
        const n = byRule.get(rule)!;
        return { text: `${rule}: ${n.total} (high ${n.high}, medium ${n.medium}, low ${n.low})`, data: { rule, ...n } };
      }),
    });
  }

  return {
    kind: 'overview',
    args: {},
    sections,
    explorerUrl: explorerLink({ view: 'map' }, o.siteUrl),
    fullQuery: 'verdant context overview',
    truncation: [
      { section: 'clusters', drop: 'detail' },
      { section: 'junctions', drop: 'items' },
      { section: 'clusters', drop: 'items' },
      { section: 'hubs', drop: 'items' },
    ],
  };
}
