import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument } from '@flowerd/core/browser';
import { cleanupSubtitle, cleanupView, clusterBand, scoreBand } from '../app/utils/cleanupLens';
import { mapSceneKey } from '../app/utils/mapSceneCache';

const load = (f: string) => parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), `../../packages/core/fixtures/${f}`), 'utf8')));
const doc = load('synthetic-500.json');
describe('cleanupView', () => {
  it('ghosts only high/high findings and drops dismissed ones', () => {
    const v = cleanupView(doc, new Set());
    expect(v.ghost.size).toBeGreaterThan(0);
    for (const t of v.ghost) expect(doc.analysis.findings.some((f) => f.subject.table === t && f.severity === 'high' && f.confidence === 'high')).toBe(true);
    const ghost = [...v.ghost][0]!;
    const dismissed = new Set(doc.analysis.findings.filter((f) => f.subject.table === ghost).map((f) => f.id));
    const v2 = cleanupView(doc, dismissed);
    expect(v2.ghost.has(ghost)).toBe(false);
    expect(v2.score.get(ghost) ?? 0).toBe(0);
    expect(v2.byTable.has(ghost)).toBe(false);
  });
  it('without dismissals, scores match the document\'s cleanupScore', () => {
    const v = cleanupView(doc, new Set());
    expect(Object.fromEntries(v.score)).toEqual(doc.analysis.cleanupScore);
  });
  it('a medium-confidence finding shades but does not ghost', () => {
    const pagila = load('pagila.json');
    const v = cleanupView(pagila, new Set());
    expect(v.ghost.size).toBe(0);
    expect(v.score.size).toBeGreaterThan(0);
  });
  it('cluster bands by share of flagged tables', () => { expect([0, 0.01, 0.149, 0.15, 0.34, 0.35, 0.59, 0.6, 1].map(clusterBand)).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4]); });
  it('bands', () => { expect([0, 0.1, 0.2, 0.3, 0.4, 0.6, 0.7, 1].map(scoreBand)).toEqual([0, 1, 1, 2, 2, 3, 3, 4]); });
  it('stats roll partitions up to their root; without stats, hasStats is empty', () => {
    expect(cleanupView(doc, new Set()).hasStats.size).toBe(500);
    const { stats: _s, ...rest } = doc;
    expect(cleanupView(rest as typeof doc, new Set()).hasStats.size).toBe(0);
  });
  it('cleanup data is not part of the map scene cache key: the lens never changes layout', () => {
    const { stats: _s, ...rest } = doc;
    const bare = { ...rest, analysis: { ...doc.analysis, findings: [], cleanupScore: {} } } as typeof doc;
    expect(mapSceneKey(bare)).toBe(mapSceneKey(doc));
  });
});

describe('cleanupSubtitle', () => {
  const f = (rule: string, severity: string, confidence: string, table = 't') => ({ id: `${rule}:${severity}${confidence}`, rule, category: 'cleanup', subject: { kind: 'table', id: table, table }, severity, confidence, summary: '', evidence: [] }) as never;
  it('uses the strongest finding (severity, then confidence) of a table with several', () => {
    const d = load('pagila.json');
    expect(cleanupSubtitle(d, [f('static-table', 'low', 'high'), f('empty-table', 'medium', 'low'), f('backup-named-table', 'medium', 'high')])).toBe('name looks like a backup');
    expect(cleanupSubtitle(d, [f('backup-named-table', 'medium', 'medium'), f('orphan-table', 'low', 'high'), f('write-only-table', 'high', 'low')])).toBe('writes, no reads in 212 days');
  });
  it('shows an index count when every finding is an unused index, and short phrases with the window length otherwise', () => {
    const d = load('pagila.json');
    const ui = { ...f('unused-index', 'high', 'medium'), id: 'a' } as never;
    expect(cleanupSubtitle(d, [ui])).toBe('1 unused index');
    expect(cleanupSubtitle(d, [ui, { ...(ui as object), id: 'b' } as never])).toBe('2 unused indexes');
    const actor = d.analysis.findings.filter((x) => x.subject.table === 'public.actor');
    expect(cleanupSubtitle(d, actor)).toBe('no reads in 212 days');
    expect(cleanupSubtitle(d, [])).toBeNull();
  });
});
