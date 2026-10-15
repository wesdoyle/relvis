import { createHash } from 'node:crypto';
import type { Catalog } from './types.ts';
import { compareStrings } from '../util/compare.ts';

/** JSON with object keys in code-unit order; keys whose value is undefined are omitted, as JSON.stringify does. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort(compareStrings);
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

const by = <T>(key: (x: T) => string) => (a: T, b: T) => compareStrings(key(a), key(b));

/**
 * SHA-256 of the catalog's structure (spec §9.4). Excluded: server version, extraction source and time, the
 * fingerprint itself, warnings, row estimates and sizes, schema owners (an environment property), and view column
 * types (a dump cannot know them), so a regenerated database and a dump of the same structure share a key.
 * Top-level arrays are sorted, so input order does not matter; arrays inside an object (column lists, enum labels)
 * keep their meaningful order.
 */
export function fingerprint(catalog: Catalog): string {
  const views = new Set(catalog.tables.filter((t) => t.kind === 'view' || t.kind === 'materialized_view').map((t) => t.id));
  const stable = {
    database: { name: catalog.database.name },
    schemas: catalog.schemas.map(({ owner: _o, ...s }) => s).sort(by((s) => s.name)),
    tables: catalog.tables.map(({ rowEstimate: _r, sizeBytes: _s, ...t }) => t).sort(by((t) => t.id)),
    columns: catalog.columns.map((c) => (views.has(c.table) ? { ...c, type: undefined } : c))
      .sort((a, b) => compareStrings(a.table, b.table) || a.ordinal - b.ordinal),
    constraints: [...catalog.constraints].sort(by((k) => k.id)),
    indexes: [...catalog.indexes].sort(by((i) => i.id)),
    types: [...catalog.types].sort(by((t) => t.id)),
    sequences: [...catalog.sequences].sort(by((s) => s.id)),
    viewDependencies: [...catalog.viewDependencies].sort((a, b) => compareStrings(a.view, b.view) || compareStrings(a.references, b.references)),
  };
  return createHash('sha256').update(canonicalJson(stable)).digest('hex');
}
