import type { Finding } from '../model/types.ts';

const W = { high: 1, medium: 0.6, low: 0.3 } as const;

/** Per-table score in 0–1: the strongest single finding (severity × confidence), so weak signals never add up to a strong one. */
export function cleanupScores(findings: Finding[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of findings) {
    if (f.category !== 'cleanup') continue;
    const v = Math.round(W[f.severity] * W[f.confidence] * 100) / 100;
    out[f.subject.table] = Math.max(out[f.subject.table] ?? 0, v);
  }
  return out;
}
