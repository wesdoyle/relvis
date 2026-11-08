import type { SchemaDocument } from '../model/types.ts';
import { partitionRoots } from '../model/partitions.ts';
import { compareStrings } from '../util/compare.ts';
import { FINDING_RULE_ORDER, coverageLine } from '../findings/format.ts';
import { clusterMembers, clusterRank, foldedSizes, hubOf, isView, sumKnown, tableById } from './common.ts';
import { fragments, plural, rowsText, sizeText } from './format.ts';
import { explorerLink } from './links.ts';
import type { ContextOptions, Draft, Item, Section } from './types.ts';

/** How many of a cluster's strongest edges to other clusters the cluster line carries as detail. */
const EDGES_PER_CLUSTER = 3;

/** Clusters kept whatever the budget: the overview exists to name them, so it never degrades to schemas and hubs alone. */
const MIN_CLUSTERS = 5;

/**
 * The whole-schema answer: schemas, clusters by importance, hubs, junctions and (when present) a findings summary.
 * Partitions are folded into their root everywhere, so counts match what the explorer map shows.
 */
export function overviewDraft(doc: SchemaDocument, o: ContextOptions): Draft {
  const tables = tableById(doc);
  const parts = partitionRoots(doc.catalog);
  const real = doc.catalog.tables.filter((t) => !parts.has(t.id));

  const { rowsOf, bytesOf } = foldedSizes(doc, parts);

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
      text: fragments(label, `${lead.isHub ? 'hub' : 'top'} ${lead.table}`, size, rowsText(rows), sizeText(bytes)),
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
    type Levels = { high: number; medium: number; low: number };
    const byRule = new Map<string, Levels & { total: number; confidence: Levels }>();
    for (const f of cleanup) {
      const n = byRule.get(f.rule) ?? { total: 0, high: 0, medium: 0, low: 0, confidence: { high: 0, medium: 0, low: 0 } };
      n.total++;
      n[f.severity]++;
      n.confidence[f.confidence]++;
      byRule.set(f.rule, n);
    }
    const ordered: string[] = FINDING_RULE_ORDER.filter((r) => byRule.has(r));
    // A rule the display order does not list is still counted in the title, so it is shown after the listed ones.
    const unlisted = [...byRule.keys()].filter((r) => !ordered.includes(r)).sort(compareStrings);
    const perRule: Item[] = [...ordered, ...unlisted].map((rule) => {
      const n = byRule.get(rule)!;
      // Confidence is only worth a word when it is less than full: a short counter window or a replica lowers every usage finding at once.
      const below = [n.confidence.medium ? `medium ${n.confidence.medium}` : '', n.confidence.low ? `low ${n.confidence.low}` : ''].filter(Boolean);
      const confidence = below.length ? `; confidence ${below.join(', ')}` : '';
      return { text: `${rule}: ${n.total} (high ${n.high}, medium ${n.medium}, low ${n.low}${confidence})`, data: { rule, ...n } };
    });
    // The coverage line comes first and is never cut: a reader who sees counts without the window they were measured over misreads them.
    sections.push({
      id: 'findings',
      title: `Cleanup findings (${cleanup.length})`,
      noun: 'rules',
      min: 1,
      items: [{ text: coverageLine(doc), data: { coverage: true } }, ...perRule],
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
