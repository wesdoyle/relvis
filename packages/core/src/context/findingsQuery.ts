import type { Cluster, Finding, SchemaDocument } from '../model/types.ts';
import { partitionRoots } from '../model/partitions.ts';
import { compareStrings } from '../util/compare.ts';
import { byImportance, clusterMembers, findingsFor, resolveTable } from './common.ts';
import { oneLine } from './format.ts';
import { explorerLink } from './links.ts';
import { ContextError, type ContextOptions, type Draft, type Item, type Section } from './types.ts';

/**
 * The cluster a subject names, by id or by a name exactly one cluster carries; a shared name is an error that offers
 * the ids. Null when nothing matches, so the subject can still be a table.
 */
function resolveCluster(doc: SchemaDocument, subject: string): Cluster | null {
  const byId = doc.analysis.clusters.find((c) => c.id === subject);
  if (byId) return byId;
  const byName = doc.analysis.clusters.filter((c) => c.name === subject);
  if (byName.length > 1) {
    const ids = byName.map((c) => c.id).sort(compareStrings);
    throw new ContextError(`cluster name "${subject}" matches several clusters: ${ids.join(', ')}; use the id`, 'unknown-subject', ids, true);
  }
  return byName[0] ?? null;
}

/**
 * The findings for a table or a cluster, with evidence, in the explorer's panel order. A cluster's findings are grouped
 * by table in importance order; a finding on a partition or its index is listed under the root.
 */
export function findingsDraft(doc: SchemaDocument, subject: string, o: ContextOptions, nearest: (q: string) => string[]): Draft {
  const parts = partitionRoots(doc.catalog);
  const item = (table: string) => (f: Finding): Item => ({
    text: `${f.rule} ${f.subject.id} · severity ${f.severity} · confidence ${f.confidence} — ${oneLine(f.summary)}`,
    ...(f.evidence.length ? { detail: f.evidence.map(oneLine) } : {}),
    data: { id: f.id, rule: f.rule, table, severity: f.severity, confidence: f.confidence },
  });

  let id: string;
  let note: string | null = null;
  let items: Item[];
  let explorerUrl: string;
  const cluster = resolveCluster(doc, subject);
  if (cluster) {
    id = cluster.id;
    items = clusterMembers(doc, cluster, parts).sort(byImportance(doc)).flatMap((t) => findingsFor(doc, t, parts).map(item(t)));
    explorerUrl = explorerLink({ c: id, lens: 'cleanup' }, o.siteUrl);
  } else {
    let table: ReturnType<typeof resolveTable>;
    try {
      table = resolveTable(doc, subject, nearest);
    } catch (e) {
      if (e instanceof ContextError) throw new ContextError(`unknown table or cluster "${subject}"`, 'unknown-subject', e.nearest);
      throw e;
    }
    id = table.id;
    note = table.note;
    items = findingsFor(doc, id, parts).map(item(id));
    explorerUrl = explorerLink({ view: 'focus', t: id, lens: 'cleanup' }, o.siteUrl);
  }

  // The partition note is part of the title, where it cannot be read as evidence and the budget cannot drop it.
  const section: Section = { id: 'findings', title: `Findings for ${cluster ? 'cluster' : 'table'} ${id} (${items.length})${note ? ` (${note})` : ''}`, items, noun: 'findings' };

  return {
    kind: 'findings',
    args: { subject: id },
    sections: [section],
    explorerUrl,
    fullQuery: `verdant context findings ${id}`,
    truncation: [{ section: 'findings', drop: 'detail' }, { section: 'findings', drop: 'items' }],
  };
}
