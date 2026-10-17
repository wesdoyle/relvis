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

describe('syntheticStats coherence', () => {
  const catalog = syntheticCatalog({ tables: 500, schemas: 6, seed: 7 });
  const stats = syntheticStats(catalog, { seed: 7, collectedAt: '2026-10-16T00:00:00Z' });
  it('never dates a scan before the counters started', () => {
    const reset = Date.parse(stats.context.statsReset!);
    for (const t of Object.values(stats.tables)) {
      if ((t.seqScan ?? 0) > 0) expect(Date.parse(t.lastSeqScan!)).toBeGreaterThan(reset);
      if ((t.idxScan ?? 0) > 0) expect(Date.parse(t.lastIdxScan!)).toBeGreaterThan(reset);
    }
  });
  it('pagila\'s replica stats look like a real standby: reads only, so only read-based rules fire', async () => {
    const { readFileSync } = await import('node:fs');
    const doc = JSON.parse(readFileSync(new URL('../fixtures/pagila.json', import.meta.url), 'utf8'));
    expect(doc.stats.context.inRecovery).toBe(true);
    for (const t of Object.values(doc.stats.tables) as Array<Record<string, number>>)
      expect([t.insertedRows, t.updatedRows, t.deletedRows, t.liveRows, t.deadRows, t.modifiedSinceAnalyze]).toEqual([0, 0, 0, 0, 0, 0]);
    const rules = new Set(doc.analysis.findings.map((f: { rule: string }) => f.rule));
    for (const r of ['unused-table', 'unused-index', 'dead-view']) expect(rules.has(r)).toBe(true);
    for (const r of ['write-only-table', 'static-table']) expect(rules.has(r)).toBe(false);
    for (const f of doc.analysis.findings as Array<{ rule: string; evidence: string[] }>) expect(f.evidence.join(' ')).not.toMatch(/rows inserted/);
  });
});
