import type { StatsContext } from '../model/types.ts';

const DAY = 86_400_000;

/** The later of two ISO timestamps, either of which may be missing. Compared as instants, not strings. */
export function laterIso(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

/**
 * The period the cumulative counters cover. Before PostgreSQL 15 a server restart clears the counters, so the window
 * starts at the later of the last reset and the server start. From 15 the counters survive clean restarts, so the last
 * reset is the start; without a recorded reset only the server start is known, which makes the window a lower bound.
 * Derived from the stats context rather than stored, so it always matches the counters it describes.
 */
export function statsWindow(ctx: Pick<StatsContext, 'collectedAt' | 'statsReset' | 'serverStartedAt' | 'serverVersionNum'>): { start: string | null; days: number | null; lowerBound: boolean } {
  const pre15 = ctx.serverVersionNum < 150000;
  let start = laterIso(ctx.statsReset, pre15 ? ctx.serverStartedAt : null);
  let lowerBound = false;
  if (start === null && ctx.serverStartedAt !== null) { start = ctx.serverStartedAt; lowerBound = true; }
  if (start === null) return { start: null, days: null, lowerBound: false };
  return { start, days: daysBetween(start, ctx.collectedAt), lowerBound };
}

/** Whole days from one instant to a later one; clock skew between collector and server never yields a negative count. */
export function daysBetween(fromIso: string, toIso: string): number {
  return Math.max(0, Math.floor((Date.parse(toIso) - Date.parse(fromIso)) / DAY));
}

export const isoDate = (iso: string) => iso.slice(0, 10);
