import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import postgres from 'postgres';
import { buildDocumentFromCatalog, extractLiveWithStats } from '../src/index.ts';
import { dockerAvailable, startReplica, usePostgres, type ReplicaPgServer } from './helpers/docker-pg.ts';

// Building a primary key scans the heap once, so every table starts with seq_scan = 1. The setup's counters are flushed
// and then reset, so the counts the tests assert come only from the activity script.
const setup = `
  create schema app;
  create table app.read_only (id int primary key, v text);
  create table app.written (id int primary key, v text);
  create table app.idle (id int primary key, v text);
  create table app.idx_target (id int primary key, k int, v text);
  create index idx_target_k on app.idx_target (k);
  create index idx_target_v on app.idx_target (v);
  insert into app.read_only select g, 'x' from generate_series(1, 200) g;
  insert into app.idx_target select g, g % 50, 'y' from generate_series(1, 2000) g;
  analyze;
  select pg_stat_force_next_flush();
  select pg_stat_reset();
`;
// pg_stat_force_next_flush (PostgreSQL 15+) makes this backend's counters visible to the extractor's session at once.
const activity = `
  select count(*) from app.read_only;
  select count(*) from app.read_only where v = 'x';
  insert into app.written values (1, 'a'), (2, 'b');
  update app.written set v = 'c' where id = 1;
  set enable_seqscan = off;
  select * from app.idx_target where k = 7;
  reset enable_seqscan;
  select pg_stat_force_next_flush();
`;

describe.skipIf(!dockerAvailable())('usage statistics (PostgreSQL 16)', () => {
  const pg = usePostgres({ image: 'postgres:16-alpine' });
  it('collects context, table, index and column stats in one snapshot', async () => {
    const url = pg.database([setup, activity]);
    const { catalog, stats } = await extractLiveWithStats(url, { stats: true });
    expect(catalog.tables.length).toBe(4);
    expect(stats).not.toBeNull();
    const s = stats!;
    expect(s.context.inRecovery).toBe(false);
    expect(s.context.serverVersionNum).toBeGreaterThanOrEqual(160000);
    expect(s.context.collectedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(s.tables['app.read_only']!.seqScan).toBeGreaterThanOrEqual(2);
    expect(s.tables['app.read_only']!.lastSeqScan).not.toBeNull();
    expect(s.tables['app.written']!.insertedRows).toBe(2);
    expect(s.tables['app.written']!.updatedRows).toBe(1);
    expect(s.tables['app.idle']!.seqScan).toBe(0);
    expect(s.tables['app.idle']!.insertedRows).toBe(0);
    expect(s.indexes['app.idx_target.idx_target_k']!.scans).toBeGreaterThanOrEqual(1);
    expect(s.indexes['app.idx_target.idx_target_v']!.scans).toBe(0);
    expect(s.indexes['app.idx_target.idx_target_v']!.sizeBytes).toBeGreaterThan(0);
    expect(s.columns['app.read_only.v']!.nullFraction).toBe(0);
    expect(catalog.extraction.warnings.filter((w) => w.code === 'stats_query_denied')).toEqual([]);
    // Keys are sorted so the document JSON is deterministic.
    expect(Object.keys(s.tables)).toEqual([...Object.keys(s.tables)].sort());
  });
  it('a populated table that is only read after a statistics reset is not reported empty', async () => {
    // pg_stat_reset zeroes n_live_tup; autoanalyze only runs after writes, so a read-only table keeps 0 there
    const url = pg.database([`
      create schema app;
      create table app.reference (id int primary key, v text);
      insert into app.reference select g, 'r' from generate_series(1, 500) g;
      analyze;
      select pg_stat_force_next_flush();
      select pg_stat_reset();
      select count(*) from app.reference;
      select pg_stat_force_next_flush();
    `]);
    const { catalog, stats } = await extractLiveWithStats(url, { stats: true });
    expect(stats!.tables['app.reference']!.liveRows).toBe(0);
    expect(catalog.tables.find((t) => t.id === 'app.reference')!.rowEstimate).toBe(500);
    const findings = buildDocumentFromCatalog(catalog, {}, stats).analysis.findings;
    expect(findings.find((f) => f.rule === 'empty-table' && f.subject.id === 'app.reference')).toBeUndefined();
  });
  it('--no-stats returns null stats', async () => {
    const url = pg.database([setup]);
    const { stats } = await extractLiveWithStats(url, { stats: false });
    expect(stats).toBeNull();
  });
  it('keeps only stats for objects in the extracted schemas', async () => {
    const url = pg.database([setup, 'create schema other; create table other.t (id int primary key); analyze other.t;']);
    const { stats } = await extractLiveWithStats(url, { stats: true, includeSchemas: ['app'] });
    expect(Object.keys(stats!.tables).every((k) => k.startsWith('app.'))).toBe(true);
    expect(Object.keys(stats!.indexes).every((k) => k.startsWith('app.'))).toBe(true);
    expect(stats!.tables['other.t']).toBeUndefined();
  });
  it('a role without SELECT on a table still extracts; its column stats are absent and no error is thrown', async () => {
    const url = pg.database([setup, activity, `
      create role flowerd_limited login password 'limited';
      grant usage on schema app to flowerd_limited;
      grant select on app.read_only to flowerd_limited;
    `]);
    const limited = url.replace(/\/\/[^@]+@/, '//flowerd_limited:limited@');
    const { stats } = await extractLiveWithStats(limited, { stats: true });
    expect(stats!.columns['app.read_only.v']).toBeDefined();
    expect(stats!.columns['app.written.v']).toBeUndefined();
  });
  it('a denied stats query leaves that part empty and records a stats_query_denied warning', async () => {
    const url = pg.database([setup, activity, `
      create role flowerd_nostat login password 'nostat';
      grant usage on schema app to flowerd_nostat;
      revoke execute on function pg_relation_size(regclass) from public;
    `], 'nostat');
    const limited = url.replace(/\/\/[^@]+@/, '//flowerd_nostat:nostat@');
    const { catalog, stats } = await extractLiveWithStats(limited, { stats: true });
    expect(stats).not.toBeNull();
    expect(stats!.indexes).toEqual({});
    expect(Object.keys(stats!.tables).length).toBe(4);
    const denied = catalog.extraction.warnings.filter((w) => w.code === 'stats_query_denied');
    expect(denied.length).toBe(1);
    expect(denied[0]!.message).toMatch(/index usage statistics/);
  });
});

describe.skipIf(!dockerAvailable())('usage statistics (PostgreSQL 15)', () => {
  const pg = usePostgres({ image: 'postgres:15-alpine' });
  it('has no last-scan times and does not fail', async () => {
    const url = pg.database([setup, activity]);
    const { stats } = await extractLiveWithStats(url, { stats: true });
    expect(stats!.context.serverVersionNum).toBeLessThan(160000);
    expect(stats!.tables['app.read_only']!.lastSeqScan).toBeNull();
    expect(stats!.tables['app.read_only']!.seqScan).toBeGreaterThanOrEqual(1);
  });
});

describe.skipIf(!dockerAvailable())('usage statistics (streaming replica)', () => {
  let server: ReplicaPgServer | null = null;
  beforeAll(async () => { server = await startReplica({ image: 'postgres:16-alpine' }); }, 180_000);
  afterAll(() => { server?.stop(); });
  it('reports inRecovery on a hot standby', async () => {
    const { standby } = await server!.database([setup]);
    const { catalog, stats } = await extractLiveWithStats(standby, { stats: true });
    expect(catalog.tables.length).toBe(4);
    expect(stats!.context.inRecovery).toBe(true);
    expect(stats!.tables['app.read_only']).toBeDefined();
  }, 60_000);
  it('a standby counts its own reads but no replayed writes, and findings rest on reads alone', async () => {
    // written on the primary (the helper waits until the standby has replayed it); analyze keeps the planner estimate honest
    const { standby } = await server!.database([setup, `
      insert into app.written select g, 'w' from generate_series(1, 1000) g;
      update app.written set v = 'u' where id <= 500;
      analyze app.written;
    `]);
    const sql = postgres(standby, { max: 1 });
    try {
      await sql`select count(*) from app.read_only`;
      await sql`select pg_stat_force_next_flush()`;
    } finally { await sql.end(); }
    const { catalog, stats } = await extractLiveWithStats(standby, { stats: true });
    const s = stats!;
    expect(s.context.inRecovery).toBe(true);
    expect(s.tables['app.written']).toMatchObject({ insertedRows: 0, updatedRows: 0, deletedRows: 0, liveRows: 0 });
    expect(s.tables['app.read_only']!.seqScan).toBeGreaterThanOrEqual(1);
    const findings = buildDocumentFromCatalog(catalog, {}, s).analysis.findings;
    const written = findings.find((f) => f.rule === 'unused-table' && f.subject.id === 'app.written')!;
    expect(written.evidence.join(' ')).not.toMatch(/rows inserted/);
    expect(written.evidence).toContain('Read on this replica only; writes are not counted on replicas.');
    expect(findings.find((f) => f.subject.id === 'app.read_only' && f.rule === 'unused-table')).toBeUndefined();
    expect(findings.filter((f) => f.rule === 'write-only-table' || f.rule === 'static-table')).toEqual([]);
    // empty-table may only come from the planner estimate there, never from the standby's zero live-row counters
    expect(findings.find((f) => f.rule === 'empty-table' && f.subject.id === 'app.written')).toBeUndefined();
    for (const f of findings.filter((x) => x.rule === 'empty-table')) expect(f.evidence[0]).toMatch(/^Row estimate is 0/);
  }, 60_000);
});
