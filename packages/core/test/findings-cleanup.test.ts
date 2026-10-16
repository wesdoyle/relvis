import { describe, it, expect } from 'vitest';
import { makeCatalog } from './helpers/catalog.ts';
import { deriveRelationships } from '../src/analyze/relationships.ts';
import { cleanupFindings } from '../src/findings/cleanup.ts';
import { cleanupScores } from '../src/findings/score.ts';
import type { Stats, TableStats } from '../src/index.ts';

const t = (o: Partial<TableStats> = {}): TableStats => ({ seqScan: 0, idxScan: 0, lastSeqScan: null, lastIdxScan: null, insertedRows: 0, updatedRows: 0, deletedRows: 0, liveRows: 10, deadRows: 0, modifiedSinceAnalyze: 0, lastVacuum: null, lastAutovacuum: null, lastAnalyze: null, lastAutoanalyze: null, ...o });
const ctx = (o = {}) => ({ collectedAt: '2026-10-16T00:00:00Z', statsReset: '2026-03-18T00:00:00Z', serverStartedAt: '2026-09-01T00:00:00Z', inRecovery: false, serverVersionNum: 160004, ...o });
const stats = (tables: Record<string, TableStats>, o: Partial<Stats> = {}): Stats => ({ context: ctx(), tables, indexes: {}, columns: {}, ...o });
const catalog = makeCatalog({ tables: {
  'p.users': { columns: ['id'], pk: ['id'] }, 'p.orders': { columns: ['id', 'user_id'], pk: ['id'] },
  'p.idle': { columns: ['id'], pk: ['id'] }, 'p.log': { columns: ['id'], pk: ['id'] }, 'p.ref': { columns: ['id'], pk: ['id'] },
  'p.orders_old': { columns: ['id'], pk: ['id'] }, 'p.radar_20160323': { columns: ['id'], pk: ['id'] },
}, fks: [['p.orders.user_id', 'p.users.id']] });
const rels = { relationships: deriveRelationships(catalog, {}) };
const find = (fs: ReturnType<typeof cleanupFindings>, rule: string, id: string) => fs.find((f) => f.rule === rule && f.subject.id === id);

describe('cleanup rules', () => {
  const s = stats({
    'p.users': t({ seqScan: 5, insertedRows: 3 }), 'p.orders': t({ idxScan: 9, insertedRows: 1 }),
    'p.idle': t(), 'p.log': t({ insertedRows: 400 }), 'p.ref': t({ seqScan: 50 }),
    'p.orders_old': t(), 'p.radar_20160323': t({ seqScan: 1 }),
  });
  const fs = cleanupFindings(catalog, rels, s);
  it('idle table → unused-table, high/high, with dated evidence', () => {
    const f = find(fs, 'unused-table', 'p.idle')!;
    expect(f).toMatchObject({ severity: 'high', confidence: 'high', category: 'cleanup', subject: { kind: 'table', id: 'p.idle', table: 'p.idle' } });
    expect(f.evidence.join(' ')).toMatch(/212 days/);
    expect(f.evidence.join(' ')).toMatch(/2026-03-18/);
  });
  it('written but never read → write-only-table, not unused-table', () => {
    expect(find(fs, 'write-only-table', 'p.log')).toBeDefined();
    expect(find(fs, 'unused-table', 'p.log')).toBeUndefined();
  });
  it('read, never written, unreferenced → static-table; referenced static table is not flagged', () => {
    expect(find(fs, 'static-table', 'p.ref')).toMatchObject({ severity: 'low' });
    expect(find(fs, 'static-table', 'p.users')).toBeUndefined();
  });
  it('orphan and backup-named are structural', () => {
    expect(find(fs, 'orphan-table', 'p.idle')).toMatchObject({ confidence: 'medium' });
    expect(find(fs, 'orphan-table', 'p.orders')).toBeUndefined();
    expect(find(fs, 'backup-named-table', 'p.orders_old')).toBeDefined();
    expect(find(fs, 'backup-named-table', 'p.radar_20160323')).toBeDefined();
  });
  it('last read older than unusedDays → unused-table even with nonzero scans (PG16)', () => {
    const s2 = stats({ ...s.tables, 'p.ref': t({ seqScan: 50, lastSeqScan: '2025-03-14T00:00:00Z' }) });
    const f = find(cleanupFindings(catalog, rels, s2), 'unused-table', 'p.ref')!;
    expect(f.evidence.join(' ')).toMatch(/2025-03-14/);
  });
  it('short window → low confidence', () => {
    const s2 = stats(s.tables, { context: ctx({ statsReset: '2026-10-12T00:00:00Z' }) });
    expect(find(cleanupFindings(catalog, rels, s2), 'unused-table', 'p.idle')!.confidence).toBe('low');
  });
  it('replica: read rules medium, write rules low with an evidence line', () => {
    const s2 = stats(s.tables, { context: ctx({ inRecovery: true }) });
    const fs2 = cleanupFindings(catalog, rels, s2);
    expect(find(fs2, 'unused-table', 'p.idle')!.confidence).toBe('medium');
    const st = find(fs2, 'static-table', 'p.ref')!;
    expect(st.confidence).toBe('low');
    expect(st.evidence.join(' ')).toMatch(/replica/i);
  });
  it('PG15 without last-scan times caps unused-table at medium', () => {
    const s2 = stats(s.tables, { context: ctx({ serverVersionNum: 150008 }) });
    expect(find(cleanupFindings(catalog, rels, s2), 'unused-table', 'p.idle')!.confidence).toBe('medium');
  });
  it('without stats only structural rules run; tables without stats are not reported unused', () => {
    const fs2 = cleanupFindings(catalog, rels, undefined);
    expect(fs2.some((f) => f.rule === 'unused-table' || f.rule === 'static-table' || f.rule === 'write-only-table')).toBe(false);
    expect(find(fs2, 'orphan-table', 'p.idle')).toBeDefined();
    const fs3 = cleanupFindings(catalog, rels, stats({ 'p.users': t({ seqScan: 1 }) }));
    expect(find(fs3, 'unused-table', 'p.idle')).toBeUndefined();
  });
  it('partitions roll up: a parent whose partitions are read is not unused', () => {
    const pc = makeCatalog({ tables: { 'p.events': { columns: ['id'], pk: ['id'], kind: 'partitioned' }, 'p.events_2026': { columns: ['id'], pk: ['id'], kind: 'partition' } } });
    pc.tables.find((x) => x.id === 'p.events_2026')!.partitionOf = 'p.events';
    const fs2 = cleanupFindings(pc, { relationships: [] }, stats({ 'p.events': t(), 'p.events_2026': t({ seqScan: 12 }) }));
    expect(find(fs2, 'unused-table', 'p.events')).toBeUndefined();
    expect(fs2.some((f) => f.subject.id === 'p.events_2026')).toBe(false);
  });
  it('unused-index: never-scanned non-unique index; large ones are high severity; PK/unique/constraint-backed skipped', () => {
    const ic = makeCatalog({ tables: { 'p.a': { columns: ['id', 'k'], pk: ['id'] } } });
    ic.indexes.push(
      { id: 'p.a.a_pkey', table: 'p.a', name: 'a_pkey', definition: '', columns: ['id'], expressions: false, unique: true, primary: true, predicate: null, method: 'btree' },
      { id: 'p.a.a_k_idx', table: 'p.a', name: 'a_k_idx', definition: '', columns: ['k'], expressions: false, unique: false, primary: false, predicate: null, method: 'btree' },
      { id: 'p.a.a_big_idx', table: 'p.a', name: 'a_big_idx', definition: '', columns: ['k'], expressions: false, unique: false, primary: false, predicate: null, method: 'btree' },
    );
    const fs2 = cleanupFindings(ic, { relationships: [] }, stats({ 'p.a': t({ seqScan: 3 }) }, { indexes: {
      'p.a.a_pkey': { scans: 0, lastScan: null, sizeBytes: 8192 }, 'p.a.a_k_idx': { scans: 0, lastScan: null, sizeBytes: 16384 }, 'p.a.a_big_idx': { scans: 0, lastScan: null, sizeBytes: 200 * 1024 * 1024 },
    } }));
    expect(find(fs2, 'unused-index', 'p.a.a_pkey')).toBeUndefined();
    expect(find(fs2, 'unused-index', 'p.a.a_k_idx')).toMatchObject({ severity: 'medium', subject: { kind: 'index', table: 'p.a' } });
    expect(find(fs2, 'unused-index', 'p.a.a_big_idx')).toMatchObject({ severity: 'high' });
  });
  it('unused index on a partition is attributed to the partition root, which the diagram shows', () => {
    const pc = makeCatalog({ tables: { 'p.events': { columns: ['id', 'k'], kind: 'partitioned' }, 'p.events_2026': { columns: ['id', 'k'], kind: 'partition' } } });
    pc.tables.find((x) => x.id === 'p.events_2026')!.partitionOf = 'p.events';
    pc.indexes.push({ id: 'p.events_2026.events_2026_k_idx', table: 'p.events_2026', name: 'events_2026_k_idx', definition: '', columns: ['k'], expressions: false, unique: false, primary: false, predicate: null, method: 'btree' });
    const fs2 = cleanupFindings(pc, { relationships: [] }, stats({ 'p.events_2026': t({ seqScan: 1 }) }, { indexes: { 'p.events_2026.events_2026_k_idx': { scans: 0, lastScan: null, sizeBytes: 8192 } } }));
    expect(find(fs2, 'unused-index', 'p.events_2026.events_2026_k_idx')).toMatchObject({ subject: { kind: 'index', table: 'p.events' } });
  });
  it('a window known only from server uptime (PG15+, no reset) is reported as a lower bound', () => {
    const s2 = stats(s.tables, { context: ctx({ statsReset: null, serverStartedAt: '2026-08-01T00:00:00Z' }) });
    expect(find(cleanupFindings(catalog, rels, s2), 'unused-table', 'p.idle')!.evidence[0]).toBe('No reads in at least 76 days (server up since 2026-08-01).');
  });
  it('an unknown window start gives low confidence', () => {
    const s2 = stats(s.tables, { context: ctx({ statsReset: null, serverStartedAt: null }) });
    expect(find(cleanupFindings(catalog, rels, s2), 'unused-table', 'p.idle')!.confidence).toBe('low');
  });
  it('dead-view over only unused tables', () => {
    const vc = makeCatalog({ tables: { 'p.x': { columns: ['id'], pk: ['id'] }, 'p.v': { columns: ['id'], kind: 'view' } } });
    vc.viewDependencies.push({ view: 'p.v', references: 'p.x' });
    const fs2 = cleanupFindings(vc, { relationships: [] }, stats({ 'p.x': t() }));
    expect(find(fs2, 'dead-view', 'p.v')).toMatchObject({ subject: { kind: 'view' } });
  });
  it('is deterministic and sorted by severity, confidence, subject id', () => {
    expect(cleanupFindings(catalog, rels, s)).toEqual(fs);
    const order = fs.map((f) => `${f.severity}|${f.confidence}`);
    const rank = { high: 0, medium: 1, low: 2 } as const;
    for (let i = 1; i < fs.length; i++) {
      const a = fs[i - 1]!, b = fs[i]!;
      expect(rank[a.severity] * 3 + rank[a.confidence] <= rank[b.severity] * 3 + rank[b.confidence] || order[i - 1] === order[i]).toBe(true);
    }
  });
});

describe('cleanupScores', () => {
  it('max of severity × confidence per table; index findings score their table', () => {
    const scores = cleanupScores([
      { id: '1', rule: 'orphan-table', category: 'cleanup', subject: { kind: 'table', id: 'p.a', table: 'p.a' }, severity: 'low', confidence: 'medium', summary: '', evidence: [] },
      { id: '2', rule: 'unused-table', category: 'cleanup', subject: { kind: 'table', id: 'p.a', table: 'p.a' }, severity: 'high', confidence: 'high', summary: '', evidence: [] },
      { id: '3', rule: 'unused-index', category: 'cleanup', subject: { kind: 'index', id: 'p.b.i', table: 'p.b' }, severity: 'medium', confidence: 'medium', summary: '', evidence: [] },
    ]);
    expect(scores).toEqual({ 'p.a': 1, 'p.b': 0.36 });
  });
});
