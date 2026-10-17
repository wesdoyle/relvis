import type { Analysis, Relationship } from '../model/types.ts';
import { resolveAnalyzeOptions, type AnalyzeOptions } from './options.ts';
import { compareStrings } from '../util/compare.ts';

export function inboundCounts(rels: Relationship[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rels) if (r.from !== r.to) m.set(r.to, (m.get(r.to) ?? 0) + 1);
  return m;
}

export function findHubs(rels: Relationship[], tableIds: string[], options: AnalyzeOptions): Analysis['hubs'] {
  const o = resolveAnalyzeOptions(options);
  const inbound = inboundCounts(rels);
  const byThreshold = new Set([...inbound].filter(([, n]) => n >= o.hubThreshold).map(([t]) => t));
  const ranked = [...inbound].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1] || compareStrings(a[0], b[0]));
  const topN = Math.floor(tableIds.length * o.hubPercentile);
  const byPercentile = new Set(ranked.slice(0, topN).map(([t]) => t));
  const chosen = byThreshold.size >= byPercentile.size ? byThreshold : byPercentile;
  return [...chosen].map((table) => ({ table, inbound: inbound.get(table) ?? 0 })).sort((a, b) => b.inbound - a.inbound || compareStrings(a.table, b.table));
}
