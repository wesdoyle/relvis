import type { Finding, FindingRule, SchemaDocument, Severity } from '../model/types.ts';
import { statsWindow, isoDate } from './window.ts';

// Browser-safe: the explorer's Findings export uses the same Markdown as the CLI.
export interface FindingsFormatOptions { minSeverity?: Severity; includeLowConfidence?: boolean; exclude?: Set<string> }

/** Heading for each rule's group, shared by the CLI output and the explorer's Findings panel. */
export const FINDING_RULE_TITLES: Record<FindingRule, string> = {
  'unused-table': 'Unused tables', 'write-only-table': 'Write-only tables', 'static-table': 'Static tables', 'empty-table': 'Empty tables',
  'orphan-table': 'Orphan tables', 'backup-named-table': 'Backup-named tables', 'unused-index': 'Unused indexes', 'dead-view': 'Dead views',
};
/** The order rule groups are listed in, most actionable first. */
export const FINDING_RULE_ORDER: readonly FindingRule[] = ['unused-table', 'write-only-table', 'dead-view', 'unused-index', 'empty-table', 'backup-named-table', 'static-table', 'orphan-table'];
const RANK = { high: 0, medium: 1, low: 2 } as const;

/** One line saying what period the usage counters cover and where they were read, or that there are none. */
export function coverageLine(doc: SchemaDocument): string {
  const s = doc.stats;
  if (!s) return 'No usage statistics in this document — structure-only findings shown';
  const w = statsWindow(s.context);
  const major = Math.floor(s.context.serverVersionNum / 10000);
  const n = w.days === null ? 'since statistics began' : `${w.lowerBound ? 'at least ' : ''}${w.days} days`;
  const since = w.days !== null && w.start ? ` (since ${isoDate(w.start)})` : '';
  // The warning follows the day count directly so the short-window variant reads "cover 4 days — usage findings have low confidence".
  const short = w.days !== null && w.days < (doc.analysis.cleanupThresholds?.minWindowDays ?? 30) ? ` — usage findings have low confidence${since}` : since;
  const source = s.context.inRecovery ? 'read from a replica — writes are not counted' : 'read from primary';
  return `Usage counters cover ${n}${short} · ${source} · PostgreSQL ${major}`;
}

function visible(doc: SchemaDocument, o: FindingsFormatOptions): Finding[] {
  return doc.analysis.findings.filter((f) => f.category === 'cleanup'
    && RANK[f.severity] <= RANK[o.minSeverity ?? 'low']
    && (o.includeLowConfidence !== false || f.confidence !== 'low')
    && !o.exclude?.has(f.id));
}
// Backslash first, so the backslashes added for pipes are not doubled; line breaks would end the table row.
const cell = (s: string) => s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n|\r/g, ' ');
const SEV_RANK = { high: 0, medium: 1, low: 2 } as const;
/** Findings order within a group: severity, then confidence, then subject id. */
export const compareFindings = (a: Finding, b: Finding): number => SEV_RANK[a.severity] - SEV_RANK[b.severity] || SEV_RANK[a.confidence] - SEV_RANK[b.confidence] || (a.subject.id < b.subject.id ? -1 : a.subject.id > b.subject.id ? 1 : 0);

export function formatFindingsMarkdown(doc: SchemaDocument, o: FindingsFormatOptions = {}): string {
  const fs = visible(doc, o);
  const out = [`# Cleanup findings — ${cell(doc.catalog.database.name)}`, '', `_${coverageLine(doc)}_`, ''];
  if (!fs.length) return [...out, 'No findings.', ''].join('\n');
  for (const rule of FINDING_RULE_ORDER) {
    const group = fs.filter((f) => f.rule === rule).sort(compareFindings);
    if (!group.length) continue;
    out.push(`## ${FINDING_RULE_TITLES[rule]} (${group.length})`, '', `| ${rule === 'unused-index' ? 'Index' : rule === 'dead-view' ? 'View' : 'Table'} | Severity | Confidence | Evidence |`, '|---|---|---|---|');
    for (const f of group) out.push(`| ${cell(f.subject.id)} | ${f.severity} | ${f.confidence} | ${cell(f.evidence.join(' '))} |`);
    out.push('');
  }
  return out.join('\n');
}

export function formatFindingsText(doc: SchemaDocument, o: FindingsFormatOptions = {}): string {
  const fs = visible(doc, o);
  const out = [`${doc.catalog.database.name}: ${fs.length} cleanup findings`, coverageLine(doc), ''];
  for (const rule of FINDING_RULE_ORDER) {
    const group = fs.filter((f) => f.rule === rule).sort(compareFindings);
    if (!group.length) continue;
    out.push(`${FINDING_RULE_TITLES[rule]} (${group.length})`);
    for (const f of group) {
      out.push(`  ${f.subject.id.padEnd(48)} ${f.severity.padEnd(6)} ${f.confidence}`);
      for (const e of f.evidence) out.push(`      ${e.replace(/\r?\n|\r/g, '\n      ')}`);
    }
    out.push('');
  }
  return out.join('\n');
}
