import type { Cluster, Finding, SchemaDocument } from '../model/types.ts';
import { partitionRoots } from '../model/partitions.ts';
import { compareFindings } from '../findings/format.ts';
import { compareStrings } from '../util/compare.ts';
import { byImportance, clusterMembers, resolveTable } from './common.ts';
import { oneLine } from './format.ts';
import { explorerLink } from './links.ts';
import { ContextError, type ContextOptions, type Draft, type Item, type Section } from './types.ts';

/**
 * The cluster a subject names: by id, or by a name that exactly one cluster carries. A name several clusters share
 * (`customer` in every schema) is ambiguous, and the ids are offered as the nearest matches. Null when no cluster
 * matches, so the subject can still be a table.
 */
function resolveCluster(doc: SchemaDocument, subject: string): Cluster | null {
  const byId = doc.analysis.clusters.find((c) => c.id === subject);
  if (byId) return byId;
  const byName = doc.analysis.clusters.filter((c) => c.name === subject);
  if (byName.length > 1) {
    const ids = byName.map((c) => c.id).sort(compareStrings);
    throw new ContextError(`cluster name "${subject}" matches several clusters: ${ids.join(', ')}; use the id`, 'unknown-subject', ids);
  }
  return byName[0] ?? null;
}

/**
 * The findings for a table or a cluster, with their evidence, in the order the explorer's findings panel lists them:
 * severity, then confidence, then subject id, with the finding id settling what is left. A cluster's findings are
 * grouped by table in importance order. A finding on a partition or one of its indexes belongs to the root the
 * partition folds to, which is also the table the item reports, so a cluster's groups are its folded members.
 */
export function findingsDraft(doc: SchemaDocument, subject: string, o: ContextOptions, nearest: (q: string) => string[]): Draft {
  const parts = partitionRoots(doc.catalog);
  const fold = (id: string): string => parts.get(id) ?? id;
  const findingsOf = (table: string): Finding[] =>
    doc.analysis.findings.filter((f) => fold(f.subject.table) === table).sort((a, b) => compareFindings(a, b) || compareStrings(a.id, b.id));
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
    items = clusterMembers(doc, cluster, parts).sort(byImportance(doc)).flatMap((t) => findingsOf(t).map(item(t)));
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
    items = findingsOf(id).map(item(id));
    explorerUrl = explorerLink({ view: 'focus', t: id, lens: 'cleanup' }, o.siteUrl);
  }

  const section: Section = { id: 'findings', title: `Findings for ${id} (${items.length})`, items, noun: 'findings' };
  // The partition note rides on the first finding; with none it is the whole answer, kept under any budget so the
  // footer never counts it as a finding, and the title still counts zero.
  if (note) {
    const first = items[0];
    if (first) first.detail = [note, ...(first.detail ?? [])];
    else {
      section.items = [{ text: note }];
      section.min = 1;
    }
  }

  return {
    kind: 'findings',
    args: { subject: id },
    sections: [section],
    explorerUrl,
    fullQuery: `verdant context findings ${id}`,
    truncation: [{ section: 'findings', drop: 'detail' }, { section: 'findings', drop: 'items' }],
  };
}
