import type { Analysis, Catalog, Confidence, Finding, FindingRule, Severity, Stats, Table } from '../model/types.ts';
import { partitionRoots } from '../model/partitions.ts';
import { compareStrings } from '../util/compare.ts';
import { statsWindow, daysBetween, isoDate, laterIso } from './window.ts';
import { rolledUpTableStats } from './rollup.ts';

export interface CleanupOptions { unusedDays?: number; minWindowDays?: number; largeIndexBytes?: number }

export const CLEANUP_DEFAULTS = { unusedDays: 90, minWindowDays: 30, largeIndexBytes: 104_857_600 } as const;

const RANK = { high: 0, medium: 1, low: 2 } as const;
const minConf = (...cs: Confidence[]): Confidence => cs.reduce<Confidence>((a, b) => (RANK[b] > RANK[a] ? b : a), 'high');

const BACKUP: Array<{ re: RegExp; describe: (m: string) => string }> = [
  { re: /_(old|bak|backup|copy|tmp|temp|archive|deprecated|legacy)(_|$)/i, describe: (m) => `contains "${m.replace(/_$/, '')}"` },
  { re: /_v\d+$/i, describe: (m) => `ends in the version suffix "${m}"` },
  { re: /\d{4}_\d{2}_\d{2}/, describe: (m) => `contains the date "${m}"` },
  { re: /\d{8}/, describe: (m) => `contains the date-like number "${m}"` },
];

function fmtBytes(b: number): string {
  if (b >= 1 << 30) return `${(b / (1 << 30)).toFixed(1)} GB`;
  if (b >= 1 << 20) return `${(b / (1 << 20)).toFixed(1)} MB`;
  return `${Math.round(b / 1024)} kB`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const subjectKind = (t: Table): 'table' | 'view' => (t.kind === 'view' || t.kind === 'materialized_view' ? 'view' : 'table');

/**
 * Cleanup findings for the tables the diagram shows (partitions are judged through their root). Structural rules
 * always run; usage rules run only when stats are present and only for tables that have stats, so a table the
 * collector could not see is never reported as unused. Pure and deterministic.
 */
export function cleanupFindings(catalog: Catalog, analysis: Pick<Analysis, 'relationships'>, stats: Stats | undefined, options: CleanupOptions = {}): Finding[] {
  const unusedDays = options.unusedDays ?? CLEANUP_DEFAULTS.unusedDays;
  const minWindowDays = options.minWindowDays ?? CLEANUP_DEFAULTS.minWindowDays;
  const largeIndexBytes = options.largeIndexBytes ?? CLEANUP_DEFAULTS.largeIndexBytes;
  const roots = partitionRoots(catalog);
  const root = (id: string) => roots.get(id) ?? id;
  const out: Finding[] = [];
  const push = (rule: FindingRule, kind: Finding['subject']['kind'], id: string, table: string, severity: Severity, confidence: Confidence, summary: string, evidence: string[]) =>
    out.push({ id: `${rule}:${id}`, rule, category: 'cleanup', subject: { kind, id, table }, severity, confidence, summary, evidence });

  const subjects = catalog.tables.filter((t) => !roots.has(t.id));
  const referenced = new Set<string>(); const touched = new Set<string>();
  for (const r of analysis.relationships) {
    const from = root(r.from), to = root(r.to);
    if (from === to) continue; // a self-reference (or a partition referencing its own root) does not connect a table to the rest
    referenced.add(to); touched.add(from); touched.add(to);
  }
  const viewReferenced = new Set(catalog.viewDependencies.map((v) => root(v.references)));

  for (const t of subjects) {
    if ((t.kind === 'table' || t.kind === 'partitioned') && !touched.has(t.id) && !viewReferenced.has(t.id))
      push('orphan-table', 'table', t.id, t.id, 'low', 'medium', 'Not connected to any other table by a foreign key, and no view uses it.', ['No foreign keys in or out; no views depend on it.']);
    if (t.kind === 'view' || t.kind === 'materialized_view') continue;
    for (const { re, describe } of BACKUP) {
      const m = re.exec(t.name);
      if (!m) continue;
      push('backup-named-table', 'table', t.id, t.id, 'medium', 'medium', 'The name looks like a backup, copy or dated snapshot.', [`Name "${t.name}" ${describe(m[0])}.`]);
      break;
    }
  }

  // A partitioned parent's own reltuples is 0 on older servers whatever its partitions hold, so judge it by its partitions.
  const partitionEstimates = new Map<string, Array<number | null>>();
  for (const t of catalog.tables) {
    const r = roots.get(t.id);
    if (r !== undefined && t.kind === 'partition') partitionEstimates.set(r, [...(partitionEstimates.get(r) ?? []), t.rowEstimate]);
  }
  /** empty-table from the planner estimate alone, for documents whose usage statistics cannot say whether a table holds rows. */
  const estimateEmpty = (unconfirmed: string) => {
    for (const t of subjects) {
      if (t.kind === 'view' || t.kind === 'foreign') continue;
      const parts = partitionEstimates.get(t.id);
      if (parts) {
        if (parts.every((n) => n === 0))
          push('empty-table', 'table', t.id, t.id, 'medium', 'low', 'Has no rows according to the planner estimate.', [`Row estimate is 0 in all ${plural(parts.length, 'partition')}; ${unconfirmed}`]);
      } else if (t.rowEstimate === 0) {
        push('empty-table', subjectKind(t), t.id, t.id, 'medium', 'low', 'Has no rows according to the planner estimate.', [`Row estimate is 0; ${unconfirmed}`]);
      }
    }
  };

  if (!stats) {
    estimateEmpty('this document has no usage statistics to confirm it.');
    return sortFindings(out);
  }

  const ctx = stats.context; const now = ctx.collectedAt;
  const win = statsWindow(ctx);
  const span = win.days === null ? 'the statistics window (start unknown)' : `${win.lowerBound ? 'at least ' : ''}${win.days} days`;
  const since = win.start === null ? '' : win.lowerBound ? ` (server up since ${isoDate(win.start)})` : ` (counters since ${isoDate(win.start)})`;
  const shortWindow: Confidence = win.days === null || win.days < minWindowDays ? 'low' : 'high';
  // A replica counts its own reads only. It does not count writes replayed from the primary, so its insert, update,
  // delete and live-row counters are always 0: rules that rest on them are not evaluated there, and unused-table
  // rests on reads alone.
  const replica = ctx.inRecovery;
  const readConf = minConf(shortWindow, replica ? 'medium' : 'high');
  const writeConf = shortWindow;
  const readNote = replica ? ['Reads counted on this replica only; reads on the primary are not included.'] : [];
  // last_seq_scan / last_idx_scan exist from PostgreSQL 16
  const noLastScan = ctx.serverVersionNum < 160000;
  const rolled = rolledUpTableStats(catalog, stats);
  // confidence of each unused-table finding, so a dead view is never more certain than the tables it rests on
  const unused = new Map<string, Confidence>();

  for (const t of subjects) {
    if (t.kind === 'view' || t.kind === 'foreign') continue;
    const s = rolled.get(t.id);
    // all read counters null means the collector could not read this table's stats (e.g. locked), not that it was never read
    if (!s || (s.seqScan === null && s.idxScan === null && s.lastSeqScan === null && s.lastIdxScan === null)) continue;
    const kind = subjectKind(t);
    const reads = (s.seqScan ?? 0) + (s.idxScan ?? 0);
    const writes = (s.insertedRows ?? 0) + (s.updatedRows ?? 0) + (s.deletedRows ?? 0);
    const lastRead = laterIso(s.lastSeqScan, s.lastIdxScan);
    const staleRead = lastRead !== null && daysBetween(lastRead, now) > unusedDays;
    const writeLine = `0 rows inserted, updated or deleted in ${span}${since}.`;
    if ((replica || writes === 0) && (reads === 0 || staleRead)) {
      const here = replica ? ' on this replica' : '';
      const readLine = reads === 0 ? `No reads${here} in ${span}${since}.` : `Last read${here} ${isoDate(lastRead!)} (${daysBetween(lastRead!, now)} days ago); ${plural(reads, 'read')} in ${span}${since}.`;
      const conf = minConf(readConf, noLastScan && lastRead === null ? 'medium' : 'high');
      const lastScanNote = noLastScan ? [`PostgreSQL ${Math.floor(ctx.serverVersionNum / 10000)} does not record last-scan times, so only the counters are checked.`] : [];
      unused.set(t.id, conf);
      if (replica) {
        push('unused-table', kind, t.id, t.id, 'high', conf, reads === 0 ? 'No reads on this replica in the statistics window.' : `Not read on this replica since ${isoDate(lastRead!)}.`, [readLine, ...lastScanNote, 'Read on this replica only; writes are not counted on replicas.']);
      } else {
        push('unused-table', kind, t.id, t.id, 'high', conf, reads === 0 ? 'No reads and no writes in the statistics window.' : `Not read since ${isoDate(lastRead!)} and no writes in the statistics window.`, [readLine, writeLine, ...lastScanNote]);
      }
    } else if (!replica && writes > 0 && reads === 0) {
      push('write-only-table', kind, t.id, t.id, 'medium', writeConf, 'Written to but never read.', [`${plural(writes, 'row')} inserted, updated or deleted, but no reads in ${span}${since}.`]);
    } else if (!replica && reads > 0 && writes === 0 && !referenced.has(t.id)) {
      push('static-table', kind, t.id, t.id, 'low', writeConf, 'Read but never written, and no foreign key references it.', [`${plural(reads, 'read')} and no writes in ${span}${since}.`, 'No foreign keys reference it.']);
    }
    // pg_stat_reset() zeroes n_live_tup and a table that is only read is not re-analyzed, so the planner estimate
    // (reltuples, which survives a reset) must agree before the table is called empty.
    const parts = partitionEstimates.get(t.id);
    const estimateAgrees = parts ? parts.every((n) => (n ?? 0) <= 0) : (t.rowEstimate ?? 0) <= 0;
    if (!replica && s.liveRows === 0 && writes === 0 && estimateAgrees)
      push('empty-table', kind, t.id, t.id, 'medium', writeConf, 'Has no rows and nothing was written to it.', [`0 live rows; ${writeLine}`]);
  }
  if (replica) estimateEmpty('usage statistics from a replica cannot confirm it, because writes are not counted on replicas.');

  const constraintNames = new Set(catalog.constraints.map((k) => `${k.table}.${k.name}`));
  // the statistics views do not track scans of a partitioned table's own index, only of its partitions' indexes
  const partitionedRoots = new Set(catalog.tables.filter((t) => t.kind === 'partitioned').map((t) => t.id));
  for (const i of catalog.indexes) {
    const is = stats.indexes[i.id];
    if (!is || is.scans !== 0 || i.primary || i.unique || constraintNames.has(`${i.table}.${i.name}`) || partitionedRoots.has(i.table)) continue;
    const big = (is.sizeBytes ?? 0) > largeIndexBytes;
    const size = is.sizeBytes === null ? '' : `; ${fmtBytes(is.sizeBytes)}`;
    push('unused-index', 'index', i.id, root(i.table), big ? 'high' : 'medium', readConf, `Index ${i.name} is never used.`, [`Index ${i.name} never scanned in ${span}${since}${size}.`, ...readNote]);
  }

  for (const v of subjects) {
    if (v.kind !== 'view' && v.kind !== 'materialized_view') continue;
    const deps = [...new Set(catalog.viewDependencies.filter((d) => d.view === v.id).map((d) => root(d.references)))].sort(compareStrings);
    if (deps.length && deps.every((d) => unused.has(d)))
      push('dead-view', 'view', v.id, v.id, 'medium', minConf(readConf, ...deps.map((d) => unused.get(d)!)), 'Every relation this view reads is unused.', [`Depends only on tables with an unused-table finding: ${deps.join(', ')}; window ${span}${since}.`, ...readNote]);
  }
  return sortFindings(out);
}

function sortFindings(fs: Finding[]): Finding[] {
  return fs.sort((a, b) => RANK[a.severity] - RANK[b.severity] || RANK[a.confidence] - RANK[b.confidence] || compareStrings(a.subject.id, b.subject.id) || compareStrings(a.rule, b.rule));
}
