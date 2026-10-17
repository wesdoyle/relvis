import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument, buildDocumentFromCatalog, coverageLine, formatFindingsMarkdown, formatFindingsText } from '../src/index.ts';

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

describe('findings output snapshots', () => {
  const base = buildDocumentFromCatalog(tiny.catalog, {}, stats);
  const finding = (rule: string, id: string, severity: string, confidence: string, evidence: string[]) =>
    ({ id: `${rule}:${id}`, rule, category: 'cleanup', subject: { kind: rule === 'unused-index' ? 'index' : 'table', id, table: id }, severity, confidence, summary: rule, evidence });
  const hand = (over: { stats?: typeof stats | null; findings?: unknown[]; name?: string } = {}) => ({
    ...base,
    catalog: { ...base.catalog, database: { ...base.catalog.database, name: over.name ?? 'shop' } },
    ...(over.stats === null ? { stats: undefined } : { stats: over.stats ?? stats }),
    analysis: { ...base.analysis, findings: over.findings ?? [
      finding('unused-table', 'app.zeta', 'medium', 'high', ['No scans in 212 days.']),
      finding('unused-table', 'app.alpha', 'high', 'medium', ['No scans in 212 days.', 'Last write 2026-01-02.']),
      finding('unused-table', 'app.beta', 'high', 'high', ['No scans in 212 days.']),
      finding('unused-index', 'app.odd|name', 'low', 'high', ['Path C:\\tmp\\', 'second line\nthird | line']),
      finding('orphan-table', 'app.lonely', 'low', 'medium', ['No foreign keys in or out.']),
    ] },
  }) as unknown as typeof base;

  it('text', () => {
    expect(formatFindingsText(hand())).toMatchInlineSnapshot(`
      "shop: 5 cleanup findings
      Usage counters cover 212 days (since 2026-03-18) · read from primary · PostgreSQL 16

      Unused tables (3)
        app.beta                                         high   high
            No scans in 212 days.
        app.alpha                                        high   medium
            No scans in 212 days.
            Last write 2026-01-02.
        app.zeta                                         medium high
            No scans in 212 days.

      Unused indexes (1)
        app.odd|name                                     low    high
            Path C:\\tmp\\
            second line
            third | line

      Orphan tables (1)
        app.lonely                                       low    medium
            No foreign keys in or out.
      "
    `);
  });
  it('markdown, with escaping and ordering by severity, confidence and id', () => {
    expect(formatFindingsMarkdown(hand({ name: 'sh|op' }))).toMatchInlineSnapshot(`
      "# Cleanup findings — sh\\|op

      _Usage counters cover 212 days (since 2026-03-18) · read from primary · PostgreSQL 16_

      ## Unused tables (3)

      | Table | Severity | Confidence | Evidence |
      |---|---|---|---|
      | app.beta | high | high | No scans in 212 days. |
      | app.alpha | high | medium | No scans in 212 days. Last write 2026-01-02. |
      | app.zeta | medium | high | No scans in 212 days. |

      ## Unused indexes (1)

      | Index | Severity | Confidence | Evidence |
      |---|---|---|---|
      | app.odd\\|name | low | high | Path C:\\\\tmp\\\\ second line third \\| line |

      ## Orphan tables (1)

      | Table | Severity | Confidence | Evidence |
      |---|---|---|---|
      | app.lonely | low | medium | No foreign keys in or out. |
      "
    `);
  });
  it('coverage lines: primary, replica, no stats, short window, custom threshold', () => {
    const lines = [
      coverageLine(hand()),
      coverageLine(hand({ stats: { ...stats, context: { ...stats.context, inRecovery: true } } })),
      coverageLine(hand({ stats: null })),
      coverageLine(hand({ stats: { ...stats, context: { ...stats.context, statsReset: '2026-10-12T00:00:00Z' } } })),
    ];
    expect(lines).toMatchInlineSnapshot(`
      [
        "Usage counters cover 212 days (since 2026-03-18) · read from primary · PostgreSQL 16",
        "Usage counters cover 212 days (since 2026-03-18) · read from a replica — writes are not counted · PostgreSQL 16",
        "No usage statistics in this document — structure-only findings shown",
        "Usage counters cover 4 days — usage findings have low confidence (since 2026-10-12) · read from primary · PostgreSQL 16",
      ]
    `);
  });
  it('the short-window warning follows the document threshold', () => {
    const s = { ...stats, context: { ...stats.context, statsReset: '2026-09-16T00:00:00Z' } }; // 30 days
    expect(coverageLine(buildDocumentFromCatalog(tiny.catalog, {}, s))).not.toMatch(/low confidence/);
    expect(coverageLine(buildDocumentFromCatalog(tiny.catalog, { minWindowDays: 60 }, s))).toMatch(/cover 30 days — usage findings have low confidence/);
  });
});
