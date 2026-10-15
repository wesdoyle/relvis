import { createHash } from 'node:crypto';
import type { Catalog } from './types.ts';
import { compareStrings } from '../util/compare.ts';

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort(compareStrings);
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** SHA-256 of the catalog with volatile fields (extractedAt, fingerprint, row estimates, sizes) removed. */
export function fingerprint(catalog: Catalog): string {
  const { extractedAt: _e, fingerprint: _f, ...database } = catalog.database;
  const stable = {
    ...catalog, database,
    tables: catalog.tables.map(({ rowEstimate: _r, sizeBytes: _s, ...t }) => t),
  };
  return createHash('sha256').update(canonicalJson(stable)).digest('hex');
}
