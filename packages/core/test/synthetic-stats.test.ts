import { describe, it, expect } from 'vitest';
import { syntheticCatalog, syntheticStats, buildDocumentFromCatalog } from '../src/index.ts';

describe('syntheticStats', () => {
  const catalog = syntheticCatalog({ tables: 500, schemas: 6, seed: 7 });
  const stats = syntheticStats(catalog, { seed: 7, collectedAt: '2026-10-16T00:00:00Z' });
  it('is deterministic and covers every non-view table and index', () => {
    expect(syntheticStats(catalog, { seed: 7, collectedAt: '2026-10-16T00:00:00Z' })).toEqual(stats);
    const tables = catalog.tables.filter((t) => t.kind !== 'view' && t.kind !== 'materialized_view');
    expect(Object.keys(stats.tables).length).toBe(tables.length);
    expect(Object.keys(stats.indexes).length).toBe(catalog.indexes.length);
  });
  it('produces a realistic spread of findings', () => {
    const doc = buildDocumentFromCatalog(catalog, {}, stats);
    const by = (r: string) => doc.analysis.findings.filter((f) => f.rule === r).length;
    expect(by('unused-table')).toBeGreaterThanOrEqual(15);
    expect(by('unused-table')).toBeLessThanOrEqual(60);
    expect(by('write-only-table')).toBeGreaterThanOrEqual(5);
    expect(by('static-table')).toBeGreaterThanOrEqual(5);
    expect(Object.keys(doc.analysis.cleanupScore).length).toBeGreaterThan(20);
  });
  it('hub tables are always active', () => {
    const doc = buildDocumentFromCatalog(catalog, {}, stats);
    for (const h of doc.analysis.hubs) expect(doc.analysis.cleanupScore[h.table] ?? 0).toBeLessThan(0.5);
  });
});
