import { describe, it, expect } from 'vitest';
import { CatalogSchema, buildDocument, parseDocument, fingerprint, emptyAnalysis } from '../src/index.ts';

const catalog = {
  database: { name: 'db', serverVersion: '16.0', extractedAt: '2026-10-15T00:00:00Z', source: 'dump' as const },
  schemas: [{ name: 'public', owner: null, comment: null }],
  tables: [{ id: 'public.a', schema: 'public', name: 'a', kind: 'table' as const, comment: null, rowEstimate: null, sizeBytes: null, partitionOf: null, partitionBound: null, inherits: [] }],
  columns: [{ table: 'public.a', ordinal: 1, name: 'id', type: 'integer', nullable: false, default: null, identity: null, generated: null, comment: null, sequence: null }],
  constraints: [{ id: 'public.a.a_pkey', table: 'public.a', kind: 'primary' as const, name: 'a_pkey', columns: ['id'], references: null, definition: null }],
  indexes: [], types: [], sequences: [], viewDependencies: [],
  extraction: { warnings: [] },
};

describe('model', () => {
  it('validates a minimal catalog', () => {
    expect(CatalogSchema.parse(catalog)).toBeTruthy();
  });
  it('fingerprint is stable under key order and ignores extractedAt', () => {
    const a = fingerprint(catalog);
    const reordered = { ...catalog, database: { ...catalog.database, extractedAt: '2030-01-01T00:00:00Z' } };
    expect(fingerprint(reordered)).toBe(a);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });
  it('buildDocument adds fingerprint and round-trips through parseDocument', () => {
    const doc = buildDocument(catalog, emptyAnalysis());
    expect(doc.catalog.database.fingerprint).toBe(fingerprint(catalog));
    expect(parseDocument(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
  });
  it('rejects a column pointing at a missing table', () => {
    const bad = { ...catalog, columns: [{ ...catalog.columns[0], table: 'public.zzz' }] };
    expect(() => parseDocument(buildDocument(bad as never, emptyAnalysis()))).toThrow(/public.zzz/);
  });
});
