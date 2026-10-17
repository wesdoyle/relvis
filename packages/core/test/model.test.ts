import { describe, it, expect } from 'vitest';
import { CatalogSchema, buildDocument, parseDocument, fingerprint, canonicalJson, emptyAnalysis } from '../src/index.ts';
import { makeCatalog } from './helpers/catalog.ts';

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
  it('makeCatalog builds a valid catalog', () => {
    const c = makeCatalog({ tables: { 'public.a': { columns: ['id'], pk: ['id'] }, 'public.b': { columns: ['id', 'a_id?'], pk: ['id'] } }, fks: [['public.b.a_id', 'public.a.id']] });
    expect(CatalogSchema.parse(c).constraints).toHaveLength(3);
    expect(c.columns.find((x) => x.name === 'a_id')?.nullable).toBe(true);
  });
});

describe('fingerprint covers structure only and is order-independent', () => {
  const two = makeCatalog({ tables: { 'public.a': { columns: ['id', 'name'], pk: ['id'] }, 'public.b': { columns: ['id', 'a_id?'], pk: ['id'] } }, fks: [['public.b.a_id', 'public.a.id', 'b_a_fk']] });
  two.viewDependencies = [{ view: 'public.v', references: 'public.a' }, { view: 'public.v', references: 'public.b' }];
  const base = fingerprint(two);
  const reverseKeys = (o: unknown): unknown => Array.isArray(o) ? o.map(reverseKeys) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).reverse().map(([k, v]) => [k, reverseKeys(v)])) : o;
  it('ignores key order', () => { expect(fingerprint(reverseKeys(two) as typeof two)).toBe(base); });
  it('ignores array order of tables, columns, constraints and view dependencies', () => {
    expect(fingerprint({ ...two, tables: [...two.tables].reverse(), columns: [...two.columns].reverse(), constraints: [...two.constraints].reverse(), viewDependencies: [...two.viewDependencies].reverse() })).toBe(base);
  });
  it('ignores server version, source, extraction time, warnings and statistics', () => {
    const changed = { ...two,
      database: { ...two.database, serverVersion: '18.1', source: 'live' as const, extractedAt: '2031-01-01T00:00:00Z', fingerprint: 'stale' },
      tables: two.tables.map((t) => ({ ...t, rowEstimate: 1234, sizeBytes: 8192 })),
      extraction: { warnings: [{ code: 'dump_no_stats', message: 'x' }] } };
    expect(fingerprint(changed)).toBe(base);
  });
  it('changes when a column type changes', () => {
    expect(fingerprint({ ...two, columns: two.columns.map((c) => (c.name === 'name' ? { ...c, type: 'text' } : c)) })).not.toBe(base);
  });
  it('canonicalJson skips undefined-valued keys', () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
  });
});

describe('document validation', () => {
  const doc = () => JSON.parse(JSON.stringify(buildDocument(catalog, emptyAnalysis())));
  it('rejects a constraint on an unknown table', () => {
    const d = doc(); d.catalog.constraints[0].table = 'public.zzz';
    expect(() => parseDocument(d)).toThrow(/constraint public.a.a_pkey refers to unknown table public.zzz/);
  });
  it('rejects an index on an unknown table', () => {
    const d = doc(); d.catalog.indexes.push({ id: 'public.zzz.i', table: 'public.zzz', name: 'i', definition: 'CREATE INDEX i ON public.zzz USING btree (id)', columns: ['id'], expressions: false, unique: false, primary: false, predicate: null, method: 'btree' });
    expect(() => parseDocument(d)).toThrow(/index public.zzz.i refers to unknown table public.zzz/);
  });
  it('parses an index written before the expressions flag existed as expressions: false', () => {
    const d = doc(); d.catalog.indexes.push({ id: 'public.a.i', table: 'public.a', name: 'i', definition: 'CREATE INDEX i ON public.a USING btree (id)', columns: ['id'], unique: false, primary: false, predicate: null, method: 'btree' });
    expect(parseDocument(d).catalog.indexes[0]!.expressions).toBe(false);
  });
  it('accepts a foreign key whose referenced table is outside the document', () => {
    const d = doc(); d.catalog.constraints.push({ id: 'public.a.a_ext_fk', table: 'public.a', kind: 'foreign', name: 'a_ext_fk', columns: ['id'], definition: null,
      references: { table: 'other.ext', columns: ['id'], onDelete: 'no action', onUpdate: 'no action', match: 'simple', deferrable: false, initiallyDeferred: false } });
    expect(parseDocument(d).catalog.constraints).toHaveLength(2);
  });
});
