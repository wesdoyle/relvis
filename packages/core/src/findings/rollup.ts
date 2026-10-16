import type { Catalog, Stats, TableStats } from '../model/types.ts';
import { partitionRoots } from '../model/partitions.ts';
import { compareStrings } from '../util/compare.ts';
import { laterIso } from './window.ts';

// null + null stays null so "not collected" (e.g. a locked relation) is not turned into a measured zero
const sum = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

/**
 * Table stats keyed by the table the diagram shows: each partition is folded into its partition root (counters
 * summed, timestamps take the latest), because the rules judge a partitioned table as a whole. Browser-safe.
 */
export function rolledUpTableStats(catalog: Pick<Catalog, 'tables'>, stats: Pick<Stats, 'tables'>): Map<string, TableStats> {
  const roots = partitionRoots(catalog);
  const out = new Map<string, TableStats>();
  for (const id of Object.keys(stats.tables).sort(compareStrings)) {
    const s = stats.tables[id]!;
    const key = roots.get(id) ?? id;
    const prev = out.get(key);
    out.set(key, prev ? {
      ...prev,
      seqScan: sum(prev.seqScan, s.seqScan), idxScan: sum(prev.idxScan, s.idxScan),
      lastSeqScan: laterIso(prev.lastSeqScan, s.lastSeqScan), lastIdxScan: laterIso(prev.lastIdxScan, s.lastIdxScan),
      insertedRows: sum(prev.insertedRows, s.insertedRows), updatedRows: sum(prev.updatedRows, s.updatedRows), deletedRows: sum(prev.deletedRows, s.deletedRows),
      liveRows: sum(prev.liveRows, s.liveRows), deadRows: sum(prev.deadRows, s.deadRows), modifiedSinceAnalyze: sum(prev.modifiedSinceAnalyze, s.modifiedSinceAnalyze),
      lastVacuum: laterIso(prev.lastVacuum, s.lastVacuum), lastAutovacuum: laterIso(prev.lastAutovacuum, s.lastAutovacuum),
      lastAnalyze: laterIso(prev.lastAnalyze, s.lastAnalyze), lastAutoanalyze: laterIso(prev.lastAutoanalyze, s.lastAutoanalyze),
    } : { ...s });
  }
  return out;
}
