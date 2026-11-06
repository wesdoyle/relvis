import type { SchemaDocument } from '../model/types.ts';
import { daysBetween } from '../findings/window.ts';
import { ContextError, type Provenance } from './types.ts';

export const DEFAULT_STALE_DAYS = 7;

export function provenance(doc: SchemaDocument, now: string, staleDays = DEFAULT_STALE_DAYS): Provenance {
  if (Number.isNaN(Date.parse(now))) throw new ContextError(`invalid now "${now}": expected an ISO instant`, 'bad-argument');
  const db = doc.catalog.database;
  const denied = doc.catalog.extraction.warnings.some((w) => w.code === 'stats_query_denied');
  const ageDays = daysBetween(db.extractedAt, now);
  return {
    database: db.name,
    extractedAt: db.extractedAt,
    source: db.source,
    stats: doc.stats ? (denied ? 'partial' : 'read') : 'none',
    fingerprint: db.fingerprint ?? null,
    stale: ageDays > staleDays,
    ageDays,
  };
}

export function provenanceLine(p: Provenance): string {
  const stats = p.stats === 'read' ? 'usage stats read' : p.stats === 'partial' ? 'usage stats partly read' : 'no usage stats';
  return `${p.database} · extracted ${p.extractedAt.slice(0, 10)} (${p.source}) · ${stats}`;
}

export function staleLine(p: Provenance): string | null {
  return p.stale ? `warning: this document is ${p.ageDays} days old; re-extract for current structure` : null;
}
