import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument, buildDocument, fingerprint, emptyAnalysis, type Stats } from '../src/index.ts';

const tiny = parseDocument(JSON.parse(readFileSync(new URL('../fixtures/tiny.json', import.meta.url), 'utf8')));
const stats: Stats = {
  context: { collectedAt: '2026-10-16T00:00:00Z', statsReset: '2026-03-18T00:00:00Z', serverStartedAt: '2026-09-01T00:00:00Z', inRecovery: false, serverVersionNum: 160004 },
  tables: { 'app.users': { seqScan: 3, idxScan: 10, lastSeqScan: '2026-10-15T00:00:00Z', lastIdxScan: null, insertedRows: 5, updatedRows: 0, deletedRows: 0, liveRows: 5, deadRows: 0, modifiedSinceAnalyze: 0, lastVacuum: null, lastAutovacuum: null, lastAnalyze: null, lastAutoanalyze: null } },
  indexes: { 'app.users.users_email_key': { scans: 0, lastScan: null, sizeBytes: 8192 } },
  columns: { 'app.users.email': { nullFraction: 0, distinctEstimate: -1 } },
};

describe('stats in the document', () => {
  it('a document without stats still parses and has empty findings', () => {
    const json = JSON.parse(JSON.stringify(tiny)) as { analysis: Record<string, unknown>; stats?: unknown };
    delete json.analysis.findings; delete json.analysis.cleanupScore; delete json.stats;
    const doc = parseDocument(json);
    expect(doc.stats).toBeUndefined();
    expect(doc.analysis.findings).toEqual([]);
    expect(doc.analysis.cleanupScore).toEqual({});
  });
  it('buildDocument attaches stats and the fingerprint ignores them', () => {
    const a = buildDocument(tiny.catalog, emptyAnalysis());
    const b = buildDocument(tiny.catalog, emptyAnalysis(), stats);
    expect(b.stats).toEqual(stats);
    expect(a.stats).toBeUndefined();
    expect(b.catalog.database.fingerprint).toBe(a.catalog.database.fingerprint);
    expect(fingerprint(b.catalog)).toBe(fingerprint(a.catalog));
  });
  it('stats round-trip through validation and tolerate unknown fields', () => {
    const doc = buildDocument(tiny.catalog, emptyAnalysis(), stats);
    const json = JSON.parse(JSON.stringify(doc));
    json.stats.tables['app.users'].futureField = 42;
    json.stats.context.futureField = 'x';
    const parsed = parseDocument(json);
    expect((parsed.stats!.tables['app.users'] as Record<string, unknown>)['futureField']).toBe(42);
    expect((parsed.stats!.context as Record<string, unknown>)['futureField']).toBe('x');
  });
  it('rejects a malformed stats block', () => {
    const doc = JSON.parse(JSON.stringify(buildDocument(tiny.catalog, emptyAnalysis(), stats)));
    doc.stats.context.inRecovery = 'yes';
    expect(() => parseDocument(doc)).toThrow();
  });
});
