import type { Catalog, IndexStats, Stats, TableStats } from '../model/types.ts';
import { compareStrings } from '../util/compare.ts';
import { rng } from './synthetic.ts';
import { deriveRelationships } from '../analyze/relationships.ts';
import { findHubs } from '../analyze/hubs.ts';

const DAY = 86_400_000;

type Profile = 'active' | 'static' | 'write-only' | 'idle' | 'stale';

/**
 * Usage statistics for a synthetic catalog, drawn from a seeded generator so the committed fixture regenerates
 * byte for byte. Profiles are weighted to give the cleanup rules something to report while keeping the tables
 * that many others reference (hubs) busy, as they would be in a real database.
 */
export function syntheticStats(catalog: Catalog, opts: { seed: number; collectedAt: string }): Stats {
  const rand = rng(opts.seed ^ 0x5eed);
  const now = Date.parse(opts.collectedAt);
  const between = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  const logUniform = (lo: number, hi: number) => Math.round(Math.exp(Math.log(lo) + rand() * (Math.log(hi) - Math.log(lo))));
  const iso = (ms: number) => new Date(ms).toISOString();
  const daysAgo = (lo: number, hi: number) => iso(now - between(lo * 24, hi * 24) * (DAY / 24));

  // the same hub definition the analysis uses, so the tables the explorer calls hubs are the ones forced to stay busy
  const hubIds = new Set(findHubs(deriveRelationships(catalog, {}), catalog.tables.map((t) => t.id), {}).map((h) => h.table));
  const isHub = (id: string) => hubIds.has(id);

  const tables: Record<string, TableStats> = {};
  const ordered = catalog.tables.filter((t) => t.kind !== 'view' && t.kind !== 'materialized_view').sort((a, b) => compareStrings(a.id, b.id));
  for (const t of ordered) {
    // every random draw happens for every table so forcing a hub to active does not shift the draws of later tables
    const p = rand();
    const drawn: Profile = p < 0.7 ? 'active' : p < 0.8 ? 'static' : p < 0.86 ? 'write-only' : p < 0.94 ? 'idle' : 'stale';
    const profile: Profile = isHub(t.id) ? 'active' : drawn;
    const reads = logUniform(100, 100_000);
    const writes = logUniform(10, 10_000);
    const seqShare = rand();
    const recentScan = daysAgo(0, 2);
    const staleScan = daysAgo(150, 600);
    const staticScan = daysAgo(3, 60);
    const emptyIdle = rand() < 0.3;
    const rowEstimate = t.rowEstimate ?? 0;
    const readable = profile === 'active' || profile === 'static' || profile === 'stale';
    const written = profile === 'active' || profile === 'write-only';
    const seq = readable ? Math.round(reads * seqShare) : 0;
    const idx = readable ? reads - seq : 0;
    const ins = written ? Math.ceil(writes * 0.6) : 0;
    const upd = written ? Math.floor(writes * 0.3) : 0;
    const del = written ? writes - ins - upd : 0;
    const lastRead = profile === 'active' ? recentScan : profile === 'stale' ? staleScan : profile === 'static' ? staticScan : null;
    tables[t.id] = {
      seqScan: seq, idxScan: idx,
      lastSeqScan: seq > 0 ? lastRead : null, lastIdxScan: idx > 0 ? lastRead : null,
      insertedRows: ins, updatedRows: upd, deletedRows: del,
      liveRows: profile === 'idle' && emptyIdle ? 0 : rowEstimate,
      deadRows: written ? Math.floor(del * 0.5) : 0,
      modifiedSinceAnalyze: written ? Math.floor(upd * 0.2) : 0,
      lastVacuum: null, lastAutovacuum: written ? recentScan : null, lastAnalyze: null, lastAutoanalyze: written ? recentScan : null,
    };
  }

  const indexes: Record<string, IndexStats> = {};
  for (const i of [...catalog.indexes].sort((a, b) => compareStrings(a.id, b.id))) {
    const used = rand() < 0.85;
    const scans = logUniform(1, 1_000_000);
    const size = logUniform(8 * 1024, 400 * 1024 * 1024);
    const last = daysAgo(0, 30);
    indexes[i.id] = { scans: used ? scans : 0, lastScan: used ? last : null, sizeBytes: size };
  }

  return {
    context: {
      collectedAt: opts.collectedAt,
      statsReset: iso(now - 212 * DAY),
      serverStartedAt: iso(now - 20 * DAY),
      inRecovery: false,
      serverVersionNum: 160004,
    },
    tables, indexes, columns: {},
  };
}
