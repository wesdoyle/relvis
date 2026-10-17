import { cleanupScores, partitionRoots, rolledUpTableStats, statsWindow, type Finding, type SchemaDocument } from '@verdant/core/browser';

export type ScoreBand = 0 | 1 | 2 | 3 | 4;
export interface CleanupView {
  /** Per-table cleanup score (0–1) from the findings that are not dismissed. */
  score: Map<string, number>;
  /** Tables with a non-dismissed finding that is both high severity and high confidence. */
  ghost: Set<string>;
  /** Non-dismissed cleanup findings per table. */
  byTable: Map<string, Finding[]>;
  /** Tables (partition roots) that have usage statistics; empty when the document carries none. */
  hasStats: Set<string>;
}

/** Shading band for a score: 0 is neutral, and the steps follow the score weights (high×high 1, high×medium 0.6, …). */
export function scoreBand(score: number): ScoreBand {
  return score <= 0 ? 0 : score <= 0.2 ? 1 : score <= 0.4 ? 2 : score <= 0.7 ? 3 : 4;
}

/**
 * Band for a cluster's overview label, from the share of its drawn tables that have findings: 0 → neutral, any → 1,
 * at least 15% → 2, 35% → 3, 60% → 4. Steps are wider at the top so a cluster mostly made of candidates stands out from
 * one with a few scattered ones.
 */
export function clusterBand(share: number): ScoreBand {
  return share <= 0 ? 0 : share < 0.15 ? 1 : share < 0.35 ? 2 : share < 0.6 ? 3 : 4;
}

/**
 * What the cleanup lens draws, from the document and the reader's dismissed finding ids. Scores are recomputed rather
 * than read from `analysis.cleanupScore` so a dismissed finding stops shading its table. Findings and statistics on a
 * partition are attributed to the partition root, since the map draws one tile per root.
 */
export function cleanupView(doc: SchemaDocument, dismissed: ReadonlySet<string>): CleanupView {
  const roots = partitionRoots(doc.catalog);
  const root = (id: string) => roots.get(id) ?? id;
  const kept = doc.analysis.findings.filter((f) => f.category === 'cleanup' && !dismissed.has(f.id));
  const score = new Map<string, number>();
  for (const [t, s] of Object.entries(cleanupScores(kept))) score.set(root(t), Math.max(score.get(root(t)) ?? 0, s));
  const ghost = new Set<string>();
  const byTable = new Map<string, Finding[]>();
  for (const f of kept) {
    const t = root(f.subject.table);
    const list = byTable.get(t); if (list) list.push(f); else byTable.set(t, [f]);
    if (f.severity === 'high' && f.confidence === 'high') ghost.add(t);
  }
  const hasStats = new Set<string>();
  if (doc.stats) for (const id of Object.keys(doc.stats.tables)) hasStats.add(root(id));
  return { score, ghost, byTable, hasStats };
}

const SEV = { high: 0, medium: 1, low: 2 } as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const shortDate = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const later = (a: string | null, b: string | null) => (a === null ? b : b === null ? a : Date.parse(b) > Date.parse(a) ? b : a);

/**
 * A short phrase for the table's strongest cleanup finding (severity, then confidence), written to fit on one line of a
 * table box: "no reads since 14 Mar 2025", "writes, no reads in 212 days", "empty". It is built from the finding's rule
 * and the usage statistics, not cut from the long evidence text. Tables whose findings are all unused indexes get an
 * index count. Returns null when there is nothing to say.
 */
export function cleanupSubtitle(doc: SchemaDocument, findings: readonly Finding[]): string | null {
  const rank = (f: Finding) => SEV[f.severity] * 3 + SEV[f.confidence];
  const strongest = (fs: Finding[]) => fs.reduce<Finding | null>((best, f) => (best === null || rank(f) < rank(best) ? f : best), null);
  const f = strongest(findings.filter((x) => x.rule !== 'unused-index'));
  if (!f) {
    const n = findings.filter((x) => x.rule === 'unused-index').length;
    return n === 0 ? null : n === 1 ? '1 unused index' : `${n} unused indexes`;
  }
  const stats = doc.stats;
  const w = stats ? statsWindow(stats.context) : null;
  const span = w && w.days !== null ? ` in ${w.lowerBound ? 'at least ' : ''}${w.days} days` : '';
  switch (f.rule) {
    case 'unused-table': {
      const s = stats ? rolledUpTableStats(doc.catalog, stats).get(f.subject.table) : undefined;
      const reads = (s?.seqScan ?? 0) + (s?.idxScan ?? 0);
      const last = s ? later(s.lastSeqScan, s.lastIdxScan) : null;
      return reads > 0 && last ? `no reads since ${shortDate(last)}` : `no reads${span}`;
    }
    case 'write-only-table': return `writes, no reads${span}`;
    case 'static-table': return `no writes${span}`;
    case 'empty-table': return 'empty';
    case 'orphan-table': return 'no relationships';
    case 'backup-named-table': return 'name looks like a backup';
    case 'dead-view': return 'reads only unused tables';
    default: return null;
  }
}
