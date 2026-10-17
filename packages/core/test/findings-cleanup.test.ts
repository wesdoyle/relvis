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
  it('replica: unused-table rests on reads only, medium confidence, with the replica line and no write counts', () => {
    // a hot standby reports zero writes and zero live rows for every table
    const rep = (o: Partial<TableStats> = {}) => t({ liveRows: 0, ...o });
    const s2 = stats({ 'p.users': rep({ seqScan: 5 }), 'p.orders': rep({ idxScan: 9 }), 'p.idle': rep(), 'p.log': rep(), 'p.ref': rep({ seqScan: 50 }), 'p.orders_old': rep(), 'p.radar_20160323': rep({ seqScan: 1 }) }, { context: ctx({ inRecovery: true }) });
    const fs2 = cleanupFindings(catalog, rels, s2);
    expect(find(fs2, 'unused-table', 'p.idle')).toMatchObject({ severity: 'high', confidence: 'medium', summary: 'No reads on this replica in the statistics window.',
      evidence: ['No reads on this replica in 212 days (counters since 2026-03-18).', 'Read on this replica only; writes are not counted on replicas.'] });
    expect(find(fs2, 'unused-table', 'p.log')).toBeDefined();
    for (const f of fs2) expect(f.evidence.join(' ')).not.toMatch(/rows inserted/);
    // write-based rules have only zeros to go on there
    for (const rule of ['write-only-table', 'static-table', 'empty-table']) expect(fs2.filter((f) => f.rule === rule), rule).toEqual([]);
  });
  it('replica: write counters are ignored, so a table written on the primary but unread here is unused, not write-only', () => {
    const s2 = stats({ ...s.tables, 'p.log': t({ insertedRows: 400 }) }, { context: ctx({ inRecovery: true }) });
    const fs2 = cleanupFindings(catalog, rels, s2);
    expect(find(fs2, 'write-only-table', 'p.log')).toBeUndefined();
    expect(find(fs2, 'unused-table', 'p.log')!.evidence[1]).toBe('Read on this replica only; writes are not counted on replicas.');
    expect(find(fs2, 'static-table', 'p.ref')).toBeUndefined();
  });
  it('replica: a stale last read is reported as a read on this replica; a short window gives low confidence', () => {
    const s2 = stats({ 'p.ref': t({ seqScan: 50, lastSeqScan: '2025-03-14T00:00:00Z', liveRows: 0 }) }, { context: ctx({ inRecovery: true }) });
    const f = find(cleanupFindings(catalog, rels, s2), 'unused-table', 'p.ref')!;
    expect(f.summary).toBe('Not read on this replica since 2025-03-14.');
    expect(f.evidence).toEqual(['Last read on this replica 2025-03-14 (581 days ago); 50 reads in 212 days (counters since 2026-03-18).', 'Read on this replica only; writes are not counted on replicas.']);
    const short = stats({ 'p.idle': t({ liveRows: 0 }) }, { context: ctx({ inRecovery: true, statsReset: '2026-10-12T00:00:00Z' }) });
    expect(find(cleanupFindings(catalog, rels, short), 'unused-table', 'p.idle')!.confidence).toBe('low');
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

describe('empty-table', () => {
  const ec = makeCatalog({ tables: { 'p.e': { columns: ['id'] }, 'p.w': { columns: ['id'] } } });
  it('stats: no live rows and no writes fires, with the window in the evidence', () => {
    const fs = cleanupFindings(ec, { relationships: [] }, stats({ 'p.e': t({ liveRows: 0, seqScan: 2 }), 'p.w': t({ liveRows: 0, insertedRows: 5, deletedRows: 5, seqScan: 1 }) }));
    expect(find(fs, 'empty-table', 'p.e')).toMatchObject({ severity: 'medium', confidence: 'high', evidence: ['0 live rows; 0 rows inserted, updated or deleted in 212 days (counters since 2026-03-18).'] });
    expect(find(fs, 'empty-table', 'p.w')).toBeUndefined();
  });
  it('stats: the planner estimate must agree, because a statistics reset zeroes live rows but not reltuples', () => {
    const rc = makeCatalog({ tables: { 'p.e': { columns: ['id'], rows: 0 }, 'p.unknown': { columns: ['id'] }, 'p.full': { columns: ['id'], rows: 500 } } });
    const fs = cleanupFindings(rc, { relationships: [] }, stats({ 'p.e': t({ liveRows: 0, seqScan: 2 }), 'p.unknown': t({ liveRows: 0, seqScan: 2 }), 'p.full': t({ liveRows: 0, seqScan: 2 }) }));
    expect(find(fs, 'empty-table', 'p.e')).toBeDefined();
    expect(find(fs, 'empty-table', 'p.unknown')).toBeDefined();
    expect(find(fs, 'empty-table', 'p.full')).toBeUndefined();
  });
  it('stats: a partitioned table needs every partition to estimate no rows', () => {
    const mk = (a: number | null, b: number | null) => {
      const pc = makeCatalog({ tables: { 'p.ev': { columns: ['id'], kind: 'partitioned', rows: 0 }, 'p.ev_a': { columns: ['id'], kind: 'partition', rows: a }, 'p.ev_b': { columns: ['id'], kind: 'partition', rows: b } } });
      for (const x of pc.tables) if (x.kind === 'partition') x.partitionOf = 'p.ev';
      return cleanupFindings(pc, { relationships: [] }, stats({ 'p.ev': t({ liveRows: 0 }), 'p.ev_a': t({ liveRows: 0, seqScan: 1 }), 'p.ev_b': t({ liveRows: 0, seqScan: 1 }) }));
    };
    expect(find(mk(0, 0), 'empty-table', 'p.ev')).toBeDefined();
    expect(find(mk(0, null), 'empty-table', 'p.ev')).toBeDefined();
    expect(find(mk(0, 1200), 'empty-table', 'p.ev')).toBeUndefined();
  });
  it('stats on a replica: live rows are not used; the planner estimate decides, at low confidence', () => {
    const rc = makeCatalog({ tables: { 'p.e': { columns: ['id'], rows: 0 }, 'p.full': { columns: ['id'], rows: 40 } } });
    const fs = cleanupFindings(rc, { relationships: [] }, stats({ 'p.e': t({ liveRows: 0, seqScan: 2 }), 'p.full': t({ liveRows: 0, seqScan: 2 }) }, { context: ctx({ inRecovery: true }) }));
    expect(find(fs, 'empty-table', 'p.e')).toMatchObject({ confidence: 'low', evidence: ['Row estimate is 0; usage statistics from a replica cannot confirm it, because writes are not counted on replicas.'] });
    expect(find(fs, 'empty-table', 'p.full')).toBeUndefined();
  });
  it('without stats: rowEstimate 0 gives low confidence; views and foreign tables are excluded', () => {
    const nc = makeCatalog({ tables: { 'p.e': { columns: ['id'], rows: 0 }, 'p.full': { columns: ['id'], rows: 40 }, 'p.unknown': { columns: ['id'] }, 'p.v': { columns: ['id'], kind: 'view', rows: 0 }, 'p.f': { columns: ['id'], kind: 'foreign', rows: 0 } } });
    const fs = cleanupFindings(nc, { relationships: [] }, undefined);
    expect(find(fs, 'empty-table', 'p.e')).toMatchObject({ confidence: 'low', evidence: ['Row estimate is 0; this document has no usage statistics to confirm it.'] });
    for (const id of ['p.full', 'p.unknown', 'p.v', 'p.f']) expect(find(fs, 'empty-table', id), id).toBeUndefined();
  });
  it('without stats: a partitioned table is empty only when every partition estimates 0 rows', () => {
    const mk = (a: number | null, b: number | null) => {
      const pc = makeCatalog({ tables: { 'p.ev': { columns: ['id'], kind: 'partitioned', rows: 0 }, 'p.ev_a': { columns: ['id'], kind: 'partition', rows: a }, 'p.ev_b': { columns: ['id'], kind: 'partition', rows: b } } });
      for (const x of pc.tables) if (x.kind === 'partition') x.partitionOf = 'p.ev';
      return cleanupFindings(pc, { relationships: [] }, undefined);
    };
    expect(find(mk(0, 0), 'empty-table', 'p.ev')!.evidence[0]).toBe('Row estimate is 0 in all 2 partitions; this document has no usage statistics to confirm it.');
    expect(find(mk(0, 1200), 'empty-table', 'p.ev')).toBeUndefined();
    expect(find(mk(0, null), 'empty-table', 'p.ev')).toBeUndefined();
    expect(mk(0, 0).some((f) => f.subject.id === 'p.ev_a')).toBe(false);
  });
});

describe('rule details', () => {
  const idx = (table: string, name: string, o: { unique?: boolean } = {}) => ({ id: `${table}.${name}`, table, name, definition: '', columns: ['k'], expressions: false, unique: o.unique ?? false, primary: false, predicate: null, method: 'btree' });
  const ic = makeCatalog({ tables: { 'p.a': { columns: ['id', 'k'], pk: ['id'] } } });
  ic.indexes.push(idx('p.a', 'a_k_key', { unique: true }), idx('p.a', 'a_k_excl'), idx('p.a', 'a_k_idx'));
  ic.constraints.push({ id: 'p.a.a_k_excl', table: 'p.a', kind: 'exclusion', name: 'a_k_excl', columns: ['k'], references: null, definition: null });
  const istats = { 'p.a.a_k_key': { scans: 0, lastScan: null, sizeBytes: 8192 }, 'p.a.a_k_excl': { scans: 0, lastScan: null, sizeBytes: 8192 }, 'p.a.a_k_idx': { scans: 0, lastScan: null, sizeBytes: 1258291 } };
  it('unused-index skips a unique non-primary index and a non-unique index backing a constraint', () => {
    const fs = cleanupFindings(ic, { relationships: [] }, stats({ 'p.a': t({ seqScan: 3 }) }, { indexes: istats }));
    expect(find(fs, 'unused-index', 'p.a.a_k_key')).toBeUndefined();
    expect(find(fs, 'unused-index', 'p.a.a_k_excl')).toBeUndefined();
    expect(find(fs, 'unused-index', 'p.a.a_k_idx')!.evidence).toEqual(['Index a_k_idx never scanned in 212 days (counters since 2026-03-18); 1.2 MB.']);
  });
  it('replica: unused-index medium with a replica line', () => {
    const fi = cleanupFindings(ic, { relationships: [] }, stats({ 'p.a': t({ seqScan: 3 }) }, { indexes: istats, context: ctx({ inRecovery: true }) }));
    const i = find(fi, 'unused-index', 'p.a.a_k_idx')!;
    expect(i.confidence).toBe('medium');
    expect(i.evidence[1]).toMatch(/replica/);
  });
  it('orphan and backup-named evidence text', () => {
    const fs = cleanupFindings(catalog, rels, undefined);
    expect(find(fs, 'orphan-table', 'p.idle')!.evidence).toEqual(['No foreign keys in or out; no views depend on it.']);
    expect(find(fs, 'backup-named-table', 'p.orders_old')!.evidence).toEqual(['Name "orders_old" contains "_old".']);
    expect(find(fs, 'backup-named-table', 'p.radar_20160323')!.evidence).toEqual(['Name "radar_20160323" contains the date-like number "20160323".']);
  });
  const vc = () => {
    const c = makeCatalog({ tables: { 'p.x': { columns: ['id'] }, 'p.y': { columns: ['id'] }, 'p.v': { columns: ['id'], kind: 'view' } } });
    c.viewDependencies.push({ view: 'p.v', references: 'p.x' }, { view: 'p.v', references: 'p.y' });
    return c;
  };
  it('dead-view: evidence lists the unused tables; one used dependency stops it', () => {
    const dead = find(cleanupFindings(vc(), { relationships: [] }, stats({ 'p.x': t(), 'p.y': t() })), 'dead-view', 'p.v')!;
    expect(dead.evidence).toEqual(['Depends only on tables with an unused-table finding: p.x, p.y; window 212 days (counters since 2026-03-18).']);
    expect(find(cleanupFindings(vc(), { relationships: [] }, stats({ 'p.x': t(), 'p.y': t({ seqScan: 4 }) })), 'dead-view', 'p.v')).toBeUndefined();
  });
  it('dead-view is never more confident than the unused-table findings it rests on', () => {
    const fs = cleanupFindings(vc(), { relationships: [] }, stats({ 'p.x': t(), 'p.y': t() }, { context: ctx({ serverVersionNum: 150008 }) }));
    expect(find(fs, 'unused-table', 'p.x')!.confidence).toBe('medium');
    expect(find(fs, 'dead-view', 'p.v')!.confidence).toBe('medium');
  });
  it('a table whose read counters were not collected gets no usage rules', () => {
    const nc = makeCatalog({ tables: { 'p.locked': { columns: ['id'] } } });
    const nul = t({ seqScan: null, idxScan: null, insertedRows: null, updatedRows: null, deletedRows: null, liveRows: null });
    const fs = cleanupFindings(nc, { relationships: [] }, stats({ 'p.locked': nul }));
    expect(fs.filter((f) => ['unused-table', 'write-only-table', 'static-table', 'empty-table'].includes(f.rule))).toEqual([]);
    expect(find(fs, 'orphan-table', 'p.locked')).toBeDefined();
  });
});
