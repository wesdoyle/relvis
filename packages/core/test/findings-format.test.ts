import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument, buildDocumentFromCatalog, coverageLine, formatFindingsMarkdown } from '../src/index.ts';

const tiny = parseDocument(JSON.parse(readFileSync(new URL('../fixtures/tiny.json', import.meta.url), 'utf8')));
const stats = {
  context: { collectedAt: '2026-10-16T00:00:00Z', statsReset: '2026-03-18T00:00:00Z', serverStartedAt: '2026-09-01T00:00:00Z', inRecovery: false, serverVersionNum: 160004 },
  tables: Object.fromEntries(tiny.catalog.tables.filter((t) => t.kind === 'table').map((t) => [t.id, { seqScan: t.id === 'app.users' ? 5 : 0, idxScan: 0, lastSeqScan: null, lastIdxScan: null, insertedRows: 0, updatedRows: 0, deletedRows: 0, liveRows: 1, deadRows: 0, modifiedSinceAnalyze: 0, lastVacuum: null, lastAutovacuum: null, lastAnalyze: null, lastAutoanalyze: null }])),
  indexes: {}, columns: {},
};

describe('findings formatting', () => {
  it('coverage line for a primary with a reset', () => {
    const doc = buildDocumentFromCatalog(tiny.catalog, {}, stats);
    expect(coverageLine(doc)).toBe('Usage counters cover 212 days (since 2026-03-18) · read from primary · PostgreSQL 16');
  });
  it('coverage variants: replica, no stats, short window', () => {
    expect(coverageLine(buildDocumentFromCatalog(tiny.catalog, {}, { ...stats, context: { ...stats.context, inRecovery: true } }))).toMatch(/read from a replica — writes are not counted/);
    expect(coverageLine(buildDocumentFromCatalog(tiny.catalog))).toBe('No usage statistics in this document — structure-only findings shown');
    expect(coverageLine(buildDocumentFromCatalog(tiny.catalog, {}, { ...stats, context: { ...stats.context, statsReset: '2026-10-12T00:00:00Z' } }))).toMatch(/cover 4 days — usage findings have low confidence/);
  });
  it('markdown groups by rule with a table per group and the coverage line first', () => {
    const md = formatFindingsMarkdown(buildDocumentFromCatalog(tiny.catalog, {}, stats));
    const lines = md.split('\n');
    expect(lines[0]).toBe('# Cleanup findings — tiny');
    expect(md).toContain('Usage counters cover 212 days');
    expect(md).toMatch(/## Unused tables \(\d+\)/);
    expect(md).toContain('| Table | Severity | Confidence | Evidence |');
    expect(md).not.toContain('app.users |'); // users is read
  });
  it('honours exclude (dismissed) and minSeverity', () => {
    const doc = buildDocumentFromCatalog(tiny.catalog, {}, stats);
    const ids = new Set(doc.analysis.findings.map((f) => f.id));
    expect(formatFindingsMarkdown(doc, { exclude: ids })).toContain('No findings');
    expect(formatFindingsMarkdown(doc, { minSeverity: 'high' })).not.toMatch(/## Orphan tables/);
  });
});
