import type { SchemaDocument } from '../model/types.ts';
import { partitionRoots } from '../model/partitions.ts';
import { compareStrings } from '../util/compare.ts';
import { FINDING_RULE_ORDER } from '../findings/format.ts';
import { clusterRank, hubOf, isView, tableById } from './common.ts';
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

  const schemas: Item[] = [...doc.catalog.schemas].sort((a, b) => compareStrings(a.name, b.name)).map((s) => {
    const mine = real.filter((t) => t.schema === s.name);
    const views = mine.filter(isView).length;
    const count = mine.length - views;
    return { text: `${s.name}: ${count} tables, ${plural(views, 'view')}`, data: { schema: s.name, tables: count, views } };
  });

  const clusters: Item[] = clusterRank(doc).map((c) => {
    const members = c.tables.filter((t) => !parts.has(t)).map((t) => tables.get(t)).filter((t) => t !== undefined);
    const rows = sumKnown(members.map((t) => t.rowEstimate));
    const bytes = sumKnown(members.map((t) => t.sizeBytes));
    const { table: lead, isHub } = hubOf(doc, c);
    const edges = doc.analysis.clusterEdges
      .filter((e) => e.from === c.id || e.to === c.id)
      .sort((a, b) => b.count - a.count || compareStrings(a.from + a.to, b.from + b.to))
      .slice(0, EDGES_PER_CLUSTER)
      .map((e) => `→ ${e.from === c.id ? e.to : e.from}: ${plural(e.count, 'relationship')}`);
    return {
      text: `${c.name} (schema ${c.schema}) · ${isHub ? 'hub' : 'top'} ${lead} · ${members.length} tables · ${rows === null ? 'rows ?' : `~${fmtCount(rows)} rows`} · ${bytes === null ? 'size ?' : fmtBytes(bytes)}`,
      ...(edges.length ? { detail: edges } : {}),
      data: { id: c.id, hub: isHub ? lead : null, top: lead, tables: members.length, rows, bytes },
    };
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
    const count = (rule: string, severity?: string) =>
      cleanup.filter((f) => f.rule === rule && (severity === undefined || f.severity === severity)).length;
    sections.push({
      id: 'findings',
      title: `Cleanup findings (${cleanup.length})`,
      noun: 'rules',
      items: FINDING_RULE_ORDER.filter((r) => count(r) > 0).map((r) => ({
        text: `${r}: ${count(r)} (high ${count(r, 'high')}, medium ${count(r, 'medium')}, low ${count(r, 'low')})`,
        data: { rule: r },
      })),
    });
  }

  return {
    kind: 'overview',
    args: {},
    sections,
    explorerUrl: explorerLink({ view: 'map' }, o.siteUrl),
    fullQuery: 'verdant context overview --budget 4000',
    truncation: [
      { section: 'clusters', drop: 'detail' },
      { section: 'junctions', drop: 'items' },
      { section: 'clusters', drop: 'items' },
      { section: 'hubs', drop: 'items' },
    ],
  };
}
