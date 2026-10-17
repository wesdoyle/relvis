# flowerd Cleanup Lens Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Collect PostgreSQL usage statistics during live extraction, derive deterministic cleanup findings (unused, write-only, static, empty, orphan, backup-named tables; unused indexes; dead views), and show them in the explorer as a Cleanup lens, an inspector Health section, a Findings panel, and a `flowerd findings` CLI command.

**Architecture:** A new optional top-level `stats` block in the schema document (outside `catalog`, so the fingerprint is untouched) is filled by guarded queries in the live extractor's snapshot transaction. A pure findings engine in `packages/core/src/findings/` runs inside `analyze()` and writes `analysis.findings` and `analysis.cleanupScore`. A browser-safe formatter renders findings as Markdown for both the CLI and the explorer. The explorer adds a `lens` URL parameter; lenses recolour and annotate without changing layout.

**Tech Stack:** TypeScript strict, zod 4, postgres 3.4 (porsager), Vitest 5, Nuxt 4.6 / Vue 3.5, Playwright 1.6x, Docker `postgres:16-alpine` and `postgres:15-alpine` for tests.

**Spec:** `docs/superpowers/specs/2026-10-16-flowerd-cleanup-lens-design.md` (and the base spec `docs/superpowers/specs/2026-10-15-flowerd-design.md`).

## Global Constraints

- `stats` is excluded from the fingerprint; documents without `stats` stay valid; unknown future stats fields are tolerated (passthrough).
- Stats are collected by default on live extraction; `--no-stats` skips them; dump extraction never has them.
- Each stats query runs under its own savepoint; a denied query records a `stats_query_denied` warning and leaves that part empty.
- Findings are pure and deterministic; "now" is `stats.context.collectedAt`, never the wall clock.
- Thresholds and defaults: `unusedDays` 90, `minWindowDays` 30, unused-index "large" threshold 100 MB (104 857 600 bytes).
- Score = max over a table's findings of severity weight × confidence weight; weights high 1.0, medium 0.6, low 0.3.
- Lenses never change layout, positions, layout cache keys or the map scene cache.
- Client code imports core only from `@flowerd/core/browser`; anything with `node:` stays in the root entry.
- Never connect to a hosted or remote database in tests; Docker on random 127.0.0.1 ports only, containers removed afterwards.
- No machine-specific paths; no company schema data committed; fixtures are synthetic or Pagila.
- Commit after every task with a conventional-commit message.

## Review Focus

1. A table that is read on a replica but written only on the primary must not be reported as `static-table` with high confidence — on a replica write-based rules are low confidence with an evidence line saying writes aren't counted. Pinned in Task 3 (rule tests).
2. Stats from PostgreSQL 15 (no `last_seq_scan`) must still produce `unused-table` from zero scans, with medium confidence, and never crash on missing last-scan fields. Pinned in Task 2 (PG15 Docker test) and Task 3.
3. A role that can read the catalog but not `pg_stats` or `pg_stat_user_indexes` must still extract, with warnings, and findings that need the missing data are simply absent (not reported as "clean"). Pinned in Task 2 (limited-role test) and Task 3.
4. A partitioned table whose partitions are each read must not be reported unused because the parent's own counters are zero; stats roll up to the root. Pinned in Task 3.
5. Dismissing a finding must hide it everywhere — panel, map shading, ghost style, focus subtitle — and survive reload, keyed by fingerprint. Pinned in Task 10.

---

### Task 1: Stats and findings in the document model

**Files:**
- Create: `packages/core/src/model/stats.ts`
- Modify: `packages/core/src/model/schema.ts` (AnalysisSchema, SchemaDocumentSchema), `packages/core/src/model/types.ts`, `packages/core/src/model/document.ts` (`emptyAnalysis`), `packages/core/src/model/build.ts` (`buildDocument`), `packages/core/src/browser.ts`, `packages/core/src/index.ts`
- Test: `packages/core/test/model-stats.test.ts`

**Interfaces:**
- Produces (exported from both entries): `StatsSchema`, `FindingSchema`; types `Stats`, `StatsContext`, `TableStats`, `IndexStats`, `ColumnStats`, `Finding`, `FindingRule`, `Severity`, `Confidence`; `buildDocument(catalog, analysis, stats?: Stats | null)`; `SchemaDocument['stats']?: Stats`; `Analysis['findings']: Finding[]`; `Analysis['cleanupScore']: Record<string, number>`.

- [ ] **Step 1: Write the failing test**

`packages/core/test/model-stats.test.ts`:
```ts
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
    const json = JSON.parse(JSON.stringify(tiny)) as Record<string, any>;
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
    expect(() => parseDocument(json)).not.toThrow();
  });
  it('rejects a malformed stats block', () => {
    const doc = JSON.parse(JSON.stringify(buildDocument(tiny.catalog, emptyAnalysis(), stats)));
    doc.stats.context.inRecovery = 'yes';
    expect(() => parseDocument(doc)).toThrow();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @flowerd/core exec vitest run test/model-stats.test.ts`
Expected: FAIL — `Stats` not exported / `buildDocument` ignores a third argument.

- [ ] **Step 3: Implement**

`packages/core/src/model/stats.ts`:
```ts
import { z } from 'zod';

const ts = z.string().nullable();
const num = z.number().nullable();

export const StatsContextSchema = z.object({
  collectedAt: z.string(),
  statsReset: ts,
  serverStartedAt: ts,
  inRecovery: z.boolean(),
  serverVersionNum: z.number().int(),
}).passthrough();

export const TableStatsSchema = z.object({
  seqScan: num, idxScan: num, lastSeqScan: ts, lastIdxScan: ts,
  insertedRows: num, updatedRows: num, deletedRows: num, liveRows: num, deadRows: num, modifiedSinceAnalyze: num,
  lastVacuum: ts, lastAutovacuum: ts, lastAnalyze: ts, lastAutoanalyze: ts,
}).passthrough();

export const IndexStatsSchema = z.object({ scans: num, lastScan: ts, sizeBytes: num }).passthrough();
export const ColumnStatsSchema = z.object({ nullFraction: num, distinctEstimate: num }).passthrough();

export const StatsSchema = z.object({
  context: StatsContextSchema,
  tables: z.record(z.string(), TableStatsSchema),
  indexes: z.record(z.string(), IndexStatsSchema),
  columns: z.record(z.string(), ColumnStatsSchema),
}).passthrough();

export const SeveritySchema = z.enum(['high', 'medium', 'low']);
export const FindingRuleSchema = z.enum(['unused-table', 'write-only-table', 'static-table', 'empty-table', 'orphan-table', 'backup-named-table', 'unused-index', 'dead-view']);
export const FindingSchema = z.object({
  id: z.string(),
  rule: FindingRuleSchema,
  category: z.enum(['cleanup', 'integrity', 'modelling']),
  subject: z.object({ kind: z.enum(['table', 'index', 'view']), id: z.string(), table: z.string() }),
  severity: SeveritySchema,
  confidence: SeveritySchema,
  summary: z.string(),
  evidence: z.array(z.string()),
});
```

In `packages/core/src/model/schema.ts`, import `StatsSchema, FindingSchema` from `./stats.ts`, re-export them, and change:
```ts
export const AnalysisSchema = z.object({
  relationships: z.array(RelationshipSchema),
  junctions: z.array(z.object({ table: z.string(), left: z.string(), right: z.string(), leftConstraint: z.string(), rightConstraint: z.string() })),
  hubs: z.array(z.object({ table: z.string(), inbound: z.number().int() })),
  clusters: z.array(ClusterSchema),
  clusterEdges: z.array(z.object({ from: z.string(), to: z.string(), count: z.number().int(), auditCount: z.number().int() })),
  importance: z.record(z.string(), z.number()),
  tableCluster: z.record(z.string(), z.string()),
  findings: z.array(FindingSchema).default([]),
  cleanupScore: z.record(z.string(), z.number()).default({}),
});

export const SchemaDocumentSchema = z.object({ version: z.literal(1), catalog: CatalogSchema, analysis: AnalysisSchema, stats: StatsSchema.optional() })
  .superRefine(/* unchanged body */);
```
(`subject.table` is the table the subject belongs to: the table itself, the index's table, or the view id — the explorer uses it to focus.)

`packages/core/src/model/types.ts` adds:
```ts
export type Stats = z.infer<typeof S.StatsSchema>;
export type StatsContext = z.infer<typeof S.StatsContextSchema>;
export type TableStats = z.infer<typeof S.TableStatsSchema>;
export type IndexStats = z.infer<typeof S.IndexStatsSchema>;
export type ColumnStats = z.infer<typeof S.ColumnStatsSchema>;
export type Finding = z.infer<typeof S.FindingSchema>;
export type FindingRule = z.infer<typeof S.FindingRuleSchema>;
export type Severity = z.infer<typeof S.SeveritySchema>;
export type Confidence = Severity;
```
(Re-export `StatsContextSchema`, `TableStatsSchema`, `IndexStatsSchema`, `ColumnStatsSchema`, `SeveritySchema`, `FindingRuleSchema` from `schema.ts` so `S.*` resolves.)

`document.ts` `emptyAnalysis()` returns `{ ..., findings: [], cleanupScore: {} }`.

`build.ts`:
```ts
export function buildDocument(catalog: Catalog, analysis: Analysis, stats?: Stats | null): SchemaDocument {
  const doc: SchemaDocument = { version: 1, catalog: { ...catalog, database: { ...catalog.database, fingerprint: fingerprint(catalog) } }, analysis };
  if (stats) doc.stats = stats;
  return doc;
}
```

- [ ] **Step 4: Run the test and the core suite**

Run: `pnpm --filter @flowerd/core exec vitest run test/model-stats.test.ts test/model.test.ts test/browser-entry.test.ts`
Expected: PASS. Then `pnpm typecheck` (fix any explorer type errors from the new required `findings`/`cleanupScore` fields by using `emptyAnalysis()` in test fixtures that build analyses by hand).

- [ ] **Step 5: Commit**

```bash
git add packages/core apps/explorer
git commit -m "feat(core): optional usage stats and findings in the schema document"
```

---

### Task 2: Collect usage statistics in the live extractor

**Files:**
- Create: `packages/core/src/extract/live/statsQueries.ts`, `packages/core/src/extract/live/savepoint.ts` (only if the hosted-connection work has not already added an equivalent savepoint helper — if it has, reuse that helper and skip creating this file)
- Modify: `packages/core/src/extract/live/index.ts`, `packages/core/src/extract/options.ts`, `packages/core/src/index.ts`
- Test: `packages/core/test/extract-stats.test.ts`

**Interfaces:**
- Consumes: `Stats` types (Task 1); the extractor's snapshot transaction.
- Produces: `extractLiveWithStats(conn: string | ConnectionOptions, options?: ExtractOptions & { stats?: boolean }): Promise<{ catalog: Catalog; stats: Stats | null }>` exported from the root entry. `extractLive` keeps its signature and returns only the catalog (it calls `extractLiveWithStats` with `stats: false`).

- [ ] **Step 1: Write the failing test**

`packages/core/test/extract-stats.test.ts` (uses the shared-container helper `usePostgres()` from `test/helpers/docker-pg.ts`; image parameterised):
```ts
import { describe, it, expect } from 'vitest';
import { extractLiveWithStats } from '../src/index.ts';
import { dockerAvailable, usePostgres } from './helpers/docker-pg.ts';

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
`;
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
    const url = await pg.database([setup, activity]);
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
  });
  it('--no-stats returns null stats', async () => {
    const url = await pg.database([setup]);
    const { stats } = await extractLiveWithStats(url, { stats: false });
    expect(stats).toBeNull();
  });
  it('a role without SELECT on a table still extracts; its column stats are absent and no error is thrown', async () => {
    const url = await pg.database([setup, activity, `
      create role flowerd_limited login password 'limited';
      grant usage on schema app to flowerd_limited;
      grant select on app.read_only to flowerd_limited;
    `]);
    const limited = url.replace(/\/\/[^@]+@/, '//flowerd_limited:limited@');
    const { stats } = await extractLiveWithStats(limited, { stats: true });
    expect(stats!.columns['app.read_only.v']).toBeDefined();
    expect(stats!.columns['app.written.v']).toBeUndefined();
  });
});

describe.skipIf(!dockerAvailable())('usage statistics (PostgreSQL 15)', () => {
  const pg = usePostgres({ image: 'postgres:15-alpine' });
  it('has no last-scan times and does not fail', async () => {
    const url = await pg.database([setup, activity.replace('select pg_stat_force_next_flush();', 'select pg_sleep(1);')]);
    const { stats } = await extractLiveWithStats(url, { stats: true });
    expect(stats!.context.serverVersionNum).toBeLessThan(160000);
    expect(stats!.tables['app.read_only']!.lastSeqScan).toBeNull();
    expect(stats!.tables['app.read_only']!.seqScan).toBeGreaterThanOrEqual(1);
  });
});
```
If `usePostgres` does not yet accept `{ image }` or a `database(sqlFiles)` method that runs SQL strings in a fresh database and returns its URL, extend the helper accordingly in this step (keep existing call sites working). PostgreSQL 15 lacks `pg_stat_force_next_flush()`; the stats collector flushes within about 500 ms, hence `pg_sleep(1)`.

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @flowerd/core exec vitest run test/extract-stats.test.ts`
Expected: FAIL — `extractLiveWithStats` is not exported.

- [ ] **Step 3: Implement the queries**

`packages/core/src/extract/live/statsQueries.ts`:
```ts
import type { TransactionSql as Sql } from 'postgres';

export interface StatsContextRow { collected_at: string; stats_reset: string | null; server_started_at: string | null; in_recovery: boolean; server_version_num: number }
export const qStatsContext = (sql: Sql) => sql<StatsContextRow[]>`
  select to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as collected_at,
    (select to_char(stats_reset at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') from pg_stat_database where datname = current_database()) as stats_reset,
    to_char(pg_postmaster_start_time() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as server_started_at,
    pg_is_in_recovery() as in_recovery,
    current_setting('server_version_num')::int as server_version_num`;

const isoCol = (sql: Sql, expr: string) => sql.unsafe(`to_char(${expr} at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`);

export interface TableStatsRow { schema: string; name: string; seq_scan: number | null; idx_scan: number | null; last_seq_scan: string | null; last_idx_scan: string | null; n_tup_ins: number | null; n_tup_upd: number | null; n_tup_del: number | null; n_live_tup: number | null; n_dead_tup: number | null; n_mod_since_analyze: number | null; last_vacuum: string | null; last_autovacuum: string | null; last_analyze: string | null; last_autoanalyze: string | null }
export const qTableStats = (sql: Sql, hasLastScan: boolean) => sql<TableStatsRow[]>`
  select schemaname as schema, relname as name,
    seq_scan::float8 as seq_scan, idx_scan::float8 as idx_scan,
    ${hasLastScan ? isoCol(sql, 'last_seq_scan') : sql`null`} as last_seq_scan,
    ${hasLastScan ? isoCol(sql, 'last_idx_scan') : sql`null`} as last_idx_scan,
    n_tup_ins::float8 as n_tup_ins, n_tup_upd::float8 as n_tup_upd, n_tup_del::float8 as n_tup_del,
    n_live_tup::float8 as n_live_tup, n_dead_tup::float8 as n_dead_tup, n_mod_since_analyze::float8 as n_mod_since_analyze,
    ${isoCol(sql, 'last_vacuum')} as last_vacuum, ${isoCol(sql, 'last_autovacuum')} as last_autovacuum,
    ${isoCol(sql, 'last_analyze')} as last_analyze, ${isoCol(sql, 'last_autoanalyze')} as last_autoanalyze
  from pg_stat_user_tables`;

export interface IndexStatsRow { schema: string; table: string; name: string; scans: number | null; last_scan: string | null; size_bytes: number | null }
export const qIndexStats = (sql: Sql, hasLastScan: boolean) => sql<IndexStatsRow[]>`
  select schemaname as schema, relname as table, indexrelname as name, idx_scan::float8 as scans,
    ${hasLastScan ? isoCol(sql, 'last_idx_scan') : sql`null`} as last_scan,
    pg_relation_size(indexrelid)::float8 as size_bytes
  from pg_stat_user_indexes`;

export interface ColumnStatsRow { schema: string; table: string; column: string; null_frac: number | null; n_distinct: number | null }
export const qColumnStats = (sql: Sql) => sql<ColumnStatsRow[]>`
  select schemaname as schema, tablename as table, attname as column, null_frac::float8 as null_frac, n_distinct::float8 as n_distinct
  from pg_stats where schemaname not in ('pg_catalog', 'information_schema')`;
```
(`pg_stats` only returns rows for columns the role may SELECT, which gives the limited-role behaviour for free.)

`packages/core/src/extract/live/savepoint.ts` (skip if the hosted work already provides one):
```ts
import type { TransactionSql } from 'postgres';
import type { Warning } from '../../model/types.ts';

const DENIED = new Set(['42501', '42883', '0A000']); // insufficient_privilege, undefined_function, feature_not_supported
let n = 0;
/** Runs `fn` under a savepoint; a permission-style failure rolls back to it, records a warning and returns `fallback`. */
export async function guarded<T>(tx: TransactionSql, label: string, code: string, warnings: Warning[], fallback: T, fn: () => Promise<T>): Promise<T> {
  const sp = `flowerd_sp_${++n}`;
  await tx.unsafe(`savepoint ${sp}`);
  try { const out = await fn(); await tx.unsafe(`release savepoint ${sp}`); return out; }
  catch (e) {
    const pg = e as { code?: string; message?: string };
    if (!pg.code || !DENIED.has(pg.code)) throw e;
    await tx.unsafe(`rollback to savepoint ${sp}`);
    warnings.push({ code, message: `Could not read ${label}: ${pg.message ?? 'permission denied'}.` });
    return fallback;
  }
}
```

- [ ] **Step 4: Implement `extractLiveWithStats`**

In `packages/core/src/extract/live/index.ts`, rename the body of `extractLive` to `extractLiveWithStats`. Inside the same `sql.begin(...)` snapshot transaction, after the catalog queries, when `options.stats !== false`:
```ts
const ctxRow = (await q2.qStatsContext(tx))[0]!;
const hasLastScan = ctxRow.server_version_num >= 160000;
const tableRows = await guarded(tx, 'table usage statistics', 'stats_query_denied', warnings, [] as q2.TableStatsRow[], () => q2.qTableStats(tx, hasLastScan));
const indexRows = await guarded(tx, 'index usage statistics', 'stats_query_denied', warnings, [] as q2.IndexStatsRow[], () => q2.qIndexStats(tx, hasLastScan));
const columnRows = await guarded(tx, 'column statistics', 'stats_query_denied', warnings, [] as q2.ColumnStatsRow[], () => q2.qColumnStats(tx));
```
and map rows into `Stats`, keeping only ids present in the extracted catalog (respecting include/exclude schemas):
```ts
const tableSet = new Set(catalogTables.map((t) => t.id));
const indexSet = new Set(catalogIndexes.map((i) => i.id));
stats = {
  context: { collectedAt: ctxRow.collected_at, statsReset: ctxRow.stats_reset, serverStartedAt: ctxRow.server_started_at, inRecovery: ctxRow.in_recovery, serverVersionNum: ctxRow.server_version_num },
  tables: Object.fromEntries(tableRows.filter((r) => tableSet.has(`${r.schema}.${r.name}`)).map((r) => [`${r.schema}.${r.name}`, {
    seqScan: r.seq_scan, idxScan: r.idx_scan, lastSeqScan: r.last_seq_scan, lastIdxScan: r.last_idx_scan,
    insertedRows: r.n_tup_ins, updatedRows: r.n_tup_upd, deletedRows: r.n_tup_del, liveRows: r.n_live_tup, deadRows: r.n_dead_tup, modifiedSinceAnalyze: r.n_mod_since_analyze,
    lastVacuum: r.last_vacuum, lastAutovacuum: r.last_autovacuum, lastAnalyze: r.last_analyze, lastAutoanalyze: r.last_autoanalyze,
  }])),
  indexes: Object.fromEntries(indexRows.filter((r) => indexSet.has(`${r.schema}.${r.table}.${r.name}`)).map((r) => [`${r.schema}.${r.table}.${r.name}`, { scans: r.scans, lastScan: r.last_scan, sizeBytes: r.size_bytes }])),
  columns: Object.fromEntries(columnRows.filter((r) => tableSet.has(`${r.schema}.${r.table}`)).map((r) => [`${r.schema}.${r.table}.${r.column}`, { nullFraction: r.null_frac, distinctEstimate: r.n_distinct }])),
};
```
Sort object keys with `compareStrings` when building (deterministic JSON). Return `{ catalog, stats }` (`stats` is `null` when disabled). Make `extractLive` call `extractLiveWithStats(conn, { ...options, stats: false })` and return `.catalog`. Add `stats?: boolean` to `ExtractOptions` in `extract/options.ts`. Export `extractLiveWithStats` from `src/index.ts` only.

- [ ] **Step 5: Run tests**

Run: `pnpm --filter @flowerd/core exec vitest run test/extract-stats.test.ts test/extract-live.test.ts`
Expected: PASS (Docker suites run; containers removed).

- [ ] **Step 6: Commit**

```bash
git add packages/core
git commit -m "feat(core): collect table, index and column usage statistics in the live snapshot"
```

---

### Task 3: Cleanup findings engine

**Files:**
- Create: `packages/core/src/findings/window.ts`, `packages/core/src/findings/rollup.ts`, `packages/core/src/findings/cleanup.ts`, `packages/core/src/findings/score.ts`, `packages/core/src/findings/index.ts`
- Modify: `packages/core/src/analyze/index.ts`, `packages/core/src/analyze/options.ts`, `packages/core/src/browser.ts`, `packages/core/src/index.ts`, spec `docs/superpowers/specs/2026-10-16-flowerd-cleanup-lens-design.md` §3.2 (unused vs write-only wording)
- Test: `packages/core/test/findings-cleanup.test.ts`, `packages/core/test/findings-window.test.ts`

**Interfaces:**
- Consumes: `Stats`, `Finding` (Task 1); `partitionRoots` (core).
- Produces: `cleanupFindings(catalog: Catalog, analysis: Pick<Analysis, 'relationships'>, stats: Stats | undefined, options?: CleanupOptions): Finding[]`; `cleanupScores(findings: Finding[]): Record<string, number>`; `statsWindow(ctx: StatsContext): { start: string | null; days: number | null; lowerBound: boolean }`; `CleanupOptions { unusedDays?: number; minWindowDays?: number; largeIndexBytes?: number }` (added to `AnalyzeOptions`); `analyze(catalog, options?, stats?)` and `buildDocumentFromCatalog(catalog, options?, stats?)` (stats passed through into `buildDocument`). Browser entry exports `statsWindow` and the `CleanupOptions` type only (rules run at extract time).

Rule semantics (authoritative for this plan; the spec §3.2 table is amended in Step 6 to match):
- `reads = (seqScan ?? 0) + (idxScan ?? 0)`; `writes = (insertedRows ?? 0) + (updatedRows ?? 0) + (deletedRows ?? 0)`; `lastRead = max(lastSeqScan, lastIdxScan)`; "now" = `context.collectedAt`.
- Subjects are non-partition tables (partitions roll up into their root: sum counters, max timestamps). Views and foreign tables never get stats rules except `dead-view`.
- `unused-table` (high): stats present for the table; `writes = 0`; and either `reads = 0`, or (`lastRead` known and older than `unusedDays`).
- `write-only-table` (medium): `writes > 0` and `reads = 0`. (Mutually exclusive with `unused-table`.)
- `static-table` (low): `reads > 0`, `writes = 0`, and no relationship has this table as `to` (referenced tables are usually reference data).
- `empty-table` (medium): `liveRows = 0` (stats) or, without stats, `rowEstimate === 0`; and `writes = 0` when stats exist.
- `orphan-table` (low, confidence medium): kind `table` or `partitioned`; not a partition; no relationship from or to it (ignoring self-references); not the `references` side of any view dependency.
- `backup-named-table` (medium, confidence medium): name matches `/_(old|bak|backup|copy|tmp|temp|archive|deprecated|legacy)(_|$)/i`, or `/_v\d+$/i`, or contains `\d{8}` or `\d{4}_\d{2}_\d{2}`.
- `unused-index` (medium; high if `sizeBytes > largeIndexBytes`): index stats `scans = 0`; not `primary`, not `unique`, and its name is not the name of a constraint on the same table; its table is not a partitioned root (partitioned-index stats are not tracked).
- `dead-view` (medium): kind `view` or `materialized_view`; at least one dependency; every referenced relation has an `unused-table` finding.
- Confidence for stats rules = minimum of: `low` if `window.days < minWindowDays`; for read-based rules (`unused-table`, `unused-index`, `dead-view`) `medium` if `inRecovery`; for write-based rules (`write-only-table`, `static-table`, `empty-table` with stats) `low` if `inRecovery`; for `unused-table` without a known `lastRead` on PG < 16, `medium`; otherwise `high`.
- Window: `start = statsReset ?? serverStartedAt`; `lowerBound = statsReset === null && serverVersionNum >= 150000` (counters persist across clean restarts from PG15, so uptime is only a lower bound); `days = floor((collectedAt − start) / 86 400 000)`.

- [ ] **Step 1: Write the failing tests**

`packages/core/test/findings-window.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { statsWindow } from '../src/findings/window.ts';

const base = { collectedAt: '2026-10-16T00:00:00Z', inRecovery: false, serverVersionNum: 160000 };
describe('statsWindow', () => {
  it('uses statsReset when present', () => {
    expect(statsWindow({ ...base, statsReset: '2026-03-18T00:00:00Z', serverStartedAt: '2026-09-01T00:00:00Z' })).toEqual({ start: '2026-03-18T00:00:00Z', days: 212, lowerBound: false });
  });
  it('falls back to server start as a lower bound on PG15+', () => {
    expect(statsWindow({ ...base, statsReset: null, serverStartedAt: '2026-10-01T00:00:00Z' })).toEqual({ start: '2026-10-01T00:00:00Z', days: 15, lowerBound: true });
  });
  it('server start is exact before PG15', () => {
    expect(statsWindow({ ...base, serverVersionNum: 140010, statsReset: null, serverStartedAt: '2026-10-01T00:00:00Z' }).lowerBound).toBe(false);
  });
  it('unknown start gives null days', () => {
    expect(statsWindow({ ...base, statsReset: null, serverStartedAt: null })).toEqual({ start: null, days: null, lowerBound: false });
  });
});
```

`packages/core/test/findings-cleanup.test.ts` (helpers build catalogs with `makeCatalog` from `test/helpers/catalog.ts` and stats objects inline):
```ts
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
```
If `makeCatalog` does not accept `kind`, extend it in this step (it already supports `kind` per the core plan; verify).

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm --filter @flowerd/core exec vitest run test/findings-window.test.ts test/findings-cleanup.test.ts`
Expected: FAIL — modules missing.

- [ ] **Step 3: Implement window, rollup, score**

`packages/core/src/findings/window.ts`:
```ts
import type { StatsContext } from '../model/types.ts';
const DAY = 86_400_000;
export function statsWindow(ctx: Pick<StatsContext, 'collectedAt' | 'statsReset' | 'serverStartedAt' | 'serverVersionNum'>): { start: string | null; days: number | null; lowerBound: boolean } {
  const start = ctx.statsReset ?? ctx.serverStartedAt ?? null;
  if (!start) return { start: null, days: null, lowerBound: false };
  return { start, days: Math.floor((Date.parse(ctx.collectedAt) - Date.parse(start)) / DAY), lowerBound: ctx.statsReset === null && ctx.serverVersionNum >= 150000 };
}
export function daysBetween(fromIso: string, toIso: string): number { return Math.floor((Date.parse(toIso) - Date.parse(fromIso)) / DAY); }
export const isoDate = (iso: string) => iso.slice(0, 10);
```

`packages/core/src/findings/rollup.ts`:
```ts
import type { Catalog, Stats, TableStats } from '../model/types.ts';
import { partitionRoots } from '../model/partitions.ts';

const sum = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));
const max = (a: string | null, b: string | null) => (a === null ? b : b === null ? a : a > b ? a : b);

/** Table stats keyed by subject table: partitions folded into their root (counters summed, timestamps maxed). */
export function rolledUpTableStats(catalog: Catalog, stats: Stats): Map<string, TableStats> {
  const roots = partitionRoots(catalog);
  const out = new Map<string, TableStats>();
  for (const [id, s] of Object.entries(stats.tables)) {
    const key = roots.get(id) ?? id;
    const prev = out.get(key);
    out.set(key, prev ? {
      ...prev,
      seqScan: sum(prev.seqScan, s.seqScan), idxScan: sum(prev.idxScan, s.idxScan),
      lastSeqScan: max(prev.lastSeqScan, s.lastSeqScan), lastIdxScan: max(prev.lastIdxScan, s.lastIdxScan),
      insertedRows: sum(prev.insertedRows, s.insertedRows), updatedRows: sum(prev.updatedRows, s.updatedRows), deletedRows: sum(prev.deletedRows, s.deletedRows),
      liveRows: sum(prev.liveRows, s.liveRows), deadRows: sum(prev.deadRows, s.deadRows), modifiedSinceAnalyze: sum(prev.modifiedSinceAnalyze, s.modifiedSinceAnalyze),
      lastVacuum: max(prev.lastVacuum, s.lastVacuum), lastAutovacuum: max(prev.lastAutovacuum, s.lastAutovacuum),
      lastAnalyze: max(prev.lastAnalyze, s.lastAnalyze), lastAutoanalyze: max(prev.lastAutoanalyze, s.lastAutoanalyze),
    } : { ...s });
  }
  return out;
}
```

`packages/core/src/findings/score.ts`:
```ts
import type { Finding } from '../model/types.ts';
const W = { high: 1, medium: 0.6, low: 0.3 } as const;
export function cleanupScores(findings: Finding[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of findings) {
    if (f.category !== 'cleanup') continue;
    const v = Math.round(W[f.severity] * W[f.confidence] * 100) / 100;
    out[f.subject.table] = Math.max(out[f.subject.table] ?? 0, v);
  }
  return out;
}
```

- [ ] **Step 4: Implement the rules**

`packages/core/src/findings/cleanup.ts`:
```ts
import type { Analysis, Catalog, Confidence, Finding, FindingRule, Severity, Stats, TableStats } from '../model/types.ts';
import { partitionRoots } from '../model/partitions.ts';
import { compareStrings } from '../util/compare.ts';
import { statsWindow, daysBetween, isoDate } from './window.ts';
import { rolledUpTableStats } from './rollup.ts';

export interface CleanupOptions { unusedDays?: number; minWindowDays?: number; largeIndexBytes?: number }
const RANK = { high: 0, medium: 1, low: 2 } as const;
const minConf = (...cs: Confidence[]): Confidence => cs.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'high' as Confidence);
const BACKUP = [/_(old|bak|backup|copy|tmp|temp|archive|deprecated|legacy)(_|$)/i, /_v\d+$/i, /\d{8}/, /\d{4}_\d{2}_\d{2}/];
const fmtBytes = (b: number) => (b >= 1 << 30 ? `${(b / (1 << 30)).toFixed(1)} GB` : b >= 1 << 20 ? `${(b / (1 << 20)).toFixed(1)} MB` : `${Math.round(b / 1024)} kB`);

export function cleanupFindings(catalog: Catalog, analysis: Pick<Analysis, 'relationships'>, stats: Stats | undefined, options: CleanupOptions = {}): Finding[] {
  const unusedDays = options.unusedDays ?? 90, minWindowDays = options.minWindowDays ?? 30, largeIndexBytes = options.largeIndexBytes ?? 104_857_600;
  const roots = partitionRoots(catalog);
  const out: Finding[] = [];
  const push = (rule: FindingRule, kind: Finding['subject']['kind'], id: string, table: string, severity: Severity, confidence: Confidence, summary: string, evidence: string[]) =>
    out.push({ id: `${rule}:${id}`, rule, category: 'cleanup', subject: { kind, id, table }, severity, confidence, summary, evidence });

  const subjects = catalog.tables.filter((t) => !roots.has(t.id));
  const referencedBy = new Map<string, number>(); const touches = new Set<string>();
  for (const r of analysis.relationships) {
    if (r.from === r.to) continue;
    const from = roots.get(r.from) ?? r.from, to = roots.get(r.to) ?? r.to;
    referencedBy.set(to, (referencedBy.get(to) ?? 0) + 1); touches.add(from); touches.add(to);
  }
  const viewReferenced = new Set(catalog.viewDependencies.map((v) => roots.get(v.references) ?? v.references));

  // structural rules
  for (const t of subjects) {
    if ((t.kind === 'table' || t.kind === 'partitioned') && !touches.has(t.id) && !viewReferenced.has(t.id))
      push('orphan-table', 'table', t.id, t.id, 'low', 'medium', 'No foreign keys in or out and no views depend on it.', ['No foreign keys in or out; no views depend on it.']);
    const hit = BACKUP.find((re) => re.test(t.name));
    if (hit && t.kind !== 'view' && t.kind !== 'materialized_view')
      push('backup-named-table', 'table', t.id, t.id, 'medium', 'medium', 'Name looks like a backup, copy or dated snapshot.', [`Name "${t.name}" matches a backup/snapshot pattern.`]);
  }

  // stats rules
  const unused = new Set<string>();
  if (stats) {
    const ctx = stats.context; const win = statsWindow(ctx); const now = ctx.collectedAt;
    const windowText = win.days === null ? 'since statistics began' : `${win.lowerBound ? 'at least ' : ''}${win.days} days${win.start ? ` (counters since ${isoDate(win.start)})` : ''}`;
    const shortWindow: Confidence = win.days !== null && win.days < minWindowDays ? 'low' : 'high';
    const readConf = minConf(shortWindow, ctx.inRecovery ? 'medium' : 'high');
    const writeConf = minConf(shortWindow, ctx.inRecovery ? 'low' : 'high');
    const replicaNote = ctx.inRecovery ? ['Read on a replica: writes made on the primary are not counted here.'] : [];
    const pre16 = ctx.serverVersionNum < 160000;
    const rolled = rolledUpTableStats(catalog, stats);
    for (const t of subjects) {
      if (t.kind === 'view' || t.kind === 'foreign') continue;
      const s: TableStats | undefined = rolled.get(t.id);
      if (!s) continue;
      const reads = (s.seqScan ?? 0) + (s.idxScan ?? 0);
      const writes = (s.insertedRows ?? 0) + (s.updatedRows ?? 0) + (s.deletedRows ?? 0);
      const lastRead = [s.lastSeqScan, s.lastIdxScan].filter((x): x is string => !!x).sort(compareStrings).pop() ?? null;
      const staleRead = lastRead !== null && daysBetween(lastRead, now) > unusedDays;
      if (writes === 0 && (reads === 0 || staleRead)) {
        const ev = reads === 0 ? [`No reads in ${windowText}.`] : [`Last read ${isoDate(lastRead!)} (${daysBetween(lastRead!, now)} days ago).`];
        ev.push(`0 rows inserted, updated or deleted in ${windowText}.`);
        push('unused-table', 'table', t.id, t.id, 'high', minConf(readConf, pre16 && !lastRead ? 'medium' : 'high'), reads === 0 ? 'No reads or writes in the statistics window.' : `Not read since ${isoDate(lastRead!)} and no writes.`, [...ev, ...replicaNote]);
        unused.add(t.id);
      } else if (writes > 0 && reads === 0) {
        push('write-only-table', 'table', t.id, t.id, 'medium', writeConf, 'Written to but never read.', [`${writes} rows inserted, updated or deleted, but no reads in ${windowText}.`, ...replicaNote]);
      } else if (reads > 0 && writes === 0 && !referencedBy.has(t.id)) {
        push('static-table', 'table', t.id, t.id, 'low', writeConf, 'Read but never written, and nothing references it.', [`${reads} reads and no writes in ${windowText}.`, 'No foreign keys reference it.', ...replicaNote]);
      }
      if (s.liveRows === 0 && writes === 0)
        push('empty-table', 'table', t.id, t.id, 'medium', writeConf, 'Has no rows and nothing was written.', [`0 live rows; no writes in ${windowText}.`, ...replicaNote]);
    }
    const constraintNames = new Set(catalog.constraints.map((k) => `${k.table}.${k.name}`));
    const partitionedRoots = new Set(catalog.tables.filter((t) => t.kind === 'partitioned').map((t) => t.id));
    for (const i of catalog.indexes) {
      const is = stats.indexes[i.id];
      if (!is || is.scans !== 0 || i.primary || i.unique || constraintNames.has(`${i.table}.${i.name}`) || partitionedRoots.has(i.table)) continue;
      const big = (is.sizeBytes ?? 0) > largeIndexBytes;
      push('unused-index', 'index', i.id, i.table, big ? 'high' : 'medium', readConf, `Index ${i.name} is never used.`, [`Index ${i.name} never scanned in ${windowText}${is.sizeBytes !== null ? `; ${fmtBytes(is.sizeBytes)}` : ''}.`, ...replicaNote]);
    }
    for (const v of subjects.filter((x) => x.kind === 'view' || x.kind === 'materialized_view')) {
      const deps = catalog.viewDependencies.filter((d) => d.view === v.id).map((d) => roots.get(d.references) ?? d.references);
      if (deps.length && deps.every((d) => unused.has(d)))
        push('dead-view', 'view', v.id, v.id, 'medium', readConf, 'Every table this view reads is unused.', [`Depends only on unused tables: ${deps.join(', ')}.`, ...replicaNote]);
    }
  } else {
    for (const t of subjects) if (t.rowEstimate === 0 && t.kind !== 'view')
      push('empty-table', 'table', t.id, t.id, 'medium', 'low', 'Has no rows (estimate).', ['Row estimate is 0; no usage statistics in this document.']);
  }
  return out.sort((a, b) => RANK[a.severity] - RANK[b.severity] || RANK[a.confidence] - RANK[b.confidence] || compareStrings(a.subject.id, b.subject.id) || compareStrings(a.rule, b.rule));
}
```

`packages/core/src/findings/index.ts` re-exports `cleanupFindings`, `cleanupScores`, `statsWindow`, `CleanupOptions`.

`analyze/options.ts`: `AnalyzeOptions` gains `unusedDays?`, `minWindowDays?`, `largeIndexBytes?` (resolved defaults 90 / 30 / 104857600).

`analyze/index.ts`:
```ts
export function analyze(catalog: Catalog, options: AnalyzeOptions = {}, stats?: Stats | null): Analysis {
  // ...existing...
  const base = { relationships, junctions: findJunctions(catalog, relationships, options), hubs, clusters, clusterEdges: clusterEdges(relationships, tableCluster), importance: computeImportance(catalog, relationships), tableCluster };
  const findings = cleanupFindings(catalog, base, stats ?? undefined, options);
  return { ...base, findings, cleanupScore: cleanupScores(findings) };
}
export function buildDocumentFromCatalog(catalog: Catalog, options: AnalyzeOptions = {}, stats?: Stats | null): SchemaDocument {
  return buildDocument(catalog, analyze(catalog, options, stats), stats);
}
```
Browser entry: `export { statsWindow } from './findings/window.ts'; export type { CleanupOptions } from './findings/cleanup.ts';`. Root entry: `export { cleanupFindings, cleanupScores, statsWindow } from './findings/index.ts';`.

- [ ] **Step 5: Run tests**

Run: `pnpm --filter @flowerd/core exec vitest run test/findings-window.test.ts test/findings-cleanup.test.ts test/browser-entry.test.ts test/analyze.test.ts`
Expected: PASS.

- [ ] **Step 6: Amend the spec's rule table**

In `docs/superpowers/specs/2026-10-16-flowerd-cleanup-lens-design.md` §3.2, change the `unused-table` row's condition to: "No reads and no writes in the window, or on PG16+ the latest read is older than `unusedDays` and there are no writes (a table that is written but never read is `write-only-table` instead)".

- [ ] **Step 7: Commit**

```bash
git add packages/core docs/superpowers/specs/2026-10-16-flowerd-cleanup-lens-design.md
git commit -m "feat(core): cleanup findings engine with confidence from the statistics window"
```

---

### Task 4: Findings Markdown formatter, CLI extract flags and `flowerd findings`

**Files:**
- Create: `packages/core/src/findings/format.ts`, `packages/cli/src/commands/findings.ts`
- Modify: `packages/core/src/browser.ts`, `packages/core/src/index.ts`, `packages/cli/src/commands/extract.ts`, `packages/cli/src/commands/analyze.ts`, `packages/cli/src/main.ts`, `README.md`
- Test: `packages/core/test/findings-format.test.ts`, `packages/cli/test/findings.test.ts`

**Interfaces:**
- Produces: `coverageLine(doc: SchemaDocument): string`; `formatFindingsMarkdown(doc: SchemaDocument, opts?: { minSeverity?: Severity; includeLowConfidence?: boolean; exclude?: Set<string> }): string`; `formatFindingsText(doc, opts?)`: string — all browser-safe, exported from both entries. CLI: `flowerd findings --schema <doc> [--format text|md|json] [--category cleanup] [--min-severity low|medium|high]`; `flowerd extract` gains `--no-stats`, `--unused-days <n>`, `--min-window-days <n>`.

- [ ] **Step 1: Write the failing tests**

`packages/core/test/findings-format.test.ts`:
```ts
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
```

`packages/cli/test/findings.test.ts`:
```ts
import { describe, it, expect, beforeAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument, buildDocumentFromCatalog, formatFindingsMarkdown } from '@flowerd/core';

const bin = fileURLToPath(new URL('../bin/flowerd.mjs', import.meta.url));
const tinySql = fileURLToPath(new URL('../../core/fixtures/tiny-schema.sql', import.meta.url));
const tinyDoc = parseDocument(JSON.parse(readFileSync(new URL('../../core/fixtures/tiny.json', import.meta.url), 'utf8')));
const env = { ...process.env }; delete env['DATABASE_URL'];
const run = (...args: string[]) => spawnSync('node', [bin, ...args], { encoding: 'utf8', env });
let docPath = ''; let doc: ReturnType<typeof buildDocumentFromCatalog>;

beforeAll(() => {
  const stats = {
    context: { collectedAt: '2026-10-16T00:00:00Z', statsReset: '2026-03-18T00:00:00Z', serverStartedAt: '2026-09-01T00:00:00Z', inRecovery: false, serverVersionNum: 160004 },
    tables: Object.fromEntries(tinyDoc.catalog.tables.filter((t) => t.kind === 'table').map((t) => [t.id, { seqScan: t.id === 'app.users' ? 5 : 0, idxScan: 0, lastSeqScan: null, lastIdxScan: null, insertedRows: 0, updatedRows: 0, deletedRows: 0, liveRows: 1, deadRows: 0, modifiedSinceAnalyze: 0, lastVacuum: null, lastAutovacuum: null, lastAnalyze: null, lastAutoanalyze: null }])),
    indexes: {}, columns: {},
  };
  doc = buildDocumentFromCatalog(tinyDoc.catalog, {}, stats);
  docPath = join(mkdtempSync(join(tmpdir(), 'flowerd-findings-')), 'doc.json');
  writeFileSync(docPath, JSON.stringify(doc));
});

describe('flowerd findings', () => {
  it('text output', () => {
    const r = run('findings', '--schema', docPath);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('Unused tables');
    expect(r.stdout).toContain('Usage counters cover 212 days');
  });
  it('markdown equals the shared formatter', () => {
    const r = run('findings', '--schema', docPath, '--format', 'md');
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(formatFindingsMarkdown(doc) + '\n');
  });
  it('json equals the document findings', () => {
    const r = run('findings', '--schema', docPath, '--format', 'json');
    expect(JSON.parse(r.stdout)).toEqual(doc.analysis.findings.filter((f) => f.category === 'cleanup'));
  });
  it('rejects a bad --min-severity', () => {
    const r = run('findings', '--schema', docPath, '--min-severity', 'bogus');
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/invalid --min-severity/);
  });
});

describe('flowerd extract stats flags', () => {
  it('dump extraction has no stats', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'flowerd-x-')), 'out.json');
    const r = run('extract', '--dump', tinySql, '-o', out);
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(readFileSync(out, 'utf8')).stats).toBeUndefined();
  });
  it('rejects --unused-days 0', () => {
    const r = run('extract', '--dump', tinySql, '--unused-days', '0');
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/--unused-days/);
  });
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm --filter @flowerd/core exec vitest run test/findings-format.test.ts && pnpm --filter flowerd exec vitest run test/findings.test.ts`
Expected: FAIL — functions/command missing.

- [ ] **Step 3: Implement the formatter**

`packages/core/src/findings/format.ts`:
```ts
import type { Finding, FindingRule, SchemaDocument, Severity } from '../model/types.ts';
import { statsWindow, isoDate } from './window.ts';

const TITLES: Record<FindingRule, string> = {
  'unused-table': 'Unused tables', 'write-only-table': 'Write-only tables', 'static-table': 'Static tables', 'empty-table': 'Empty tables',
  'orphan-table': 'Orphan tables', 'backup-named-table': 'Backup-named tables', 'unused-index': 'Unused indexes', 'dead-view': 'Dead views',
};
const ORDER: FindingRule[] = ['unused-table', 'write-only-table', 'dead-view', 'unused-index', 'empty-table', 'backup-named-table', 'static-table', 'orphan-table'];
const RANK = { high: 0, medium: 1, low: 2 } as const;

export function coverageLine(doc: SchemaDocument): string {
  const s = doc.stats;
  if (!s) return 'No usage statistics in this document — structure-only findings shown';
  const w = statsWindow(s.context);
  const major = Math.floor(s.context.serverVersionNum / 10000);
  const days = w.days === null ? 'since statistics began' : `${w.lowerBound ? 'at least ' : ''}${w.days} days${w.start ? ` (since ${isoDate(w.start)})` : ''}`;
  const short = w.days !== null && w.days < 30 ? ' — usage findings have low confidence' : '';
  const source = s.context.inRecovery ? 'read from a replica — writes are not counted' : 'read from primary';
  return `Usage counters cover ${days}${short} · ${source} · PostgreSQL ${major}`;
}

function visible(doc: SchemaDocument, o: { minSeverity?: Severity; includeLowConfidence?: boolean; exclude?: Set<string> }): Finding[] {
  return doc.analysis.findings.filter((f) => f.category === 'cleanup'
    && RANK[f.severity] <= RANK[o.minSeverity ?? 'low']
    && (o.includeLowConfidence !== false || f.confidence !== 'low')
    && !o.exclude?.has(f.id));
}
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function formatFindingsMarkdown(doc: SchemaDocument, o: { minSeverity?: Severity; includeLowConfidence?: boolean; exclude?: Set<string> } = {}): string {
  const fs = visible(doc, o);
  const out = [`# Cleanup findings — ${doc.catalog.database.name}`, '', `_${coverageLine(doc)}_`, ''];
  if (!fs.length) return [...out, 'No findings.', ''].join('\n');
  for (const rule of ORDER) {
    const group = fs.filter((f) => f.rule === rule);
    if (!group.length) continue;
    out.push(`## ${TITLES[rule]} (${group.length})`, '', `| ${rule === 'unused-index' ? 'Index' : rule === 'dead-view' ? 'View' : 'Table'} | Severity | Confidence | Evidence |`, '|---|---|---|---|');
    for (const f of group) out.push(`| ${cell(f.subject.id)} | ${f.severity} | ${f.confidence} | ${cell(f.evidence.join(' '))} |`);
    out.push('');
  }
  return out.join('\n');
}

export function formatFindingsText(doc: SchemaDocument, o: { minSeverity?: Severity; includeLowConfidence?: boolean } = {}): string {
  const fs = visible(doc, o);
  const out = [`${doc.catalog.database.name}: ${fs.length} cleanup findings`, coverageLine(doc), ''];
  for (const rule of ORDER) {
    const group = fs.filter((f) => f.rule === rule);
    if (!group.length) continue;
    out.push(`${TITLES[rule]} (${group.length})`);
    for (const f of group) out.push(`  ${f.subject.id.padEnd(48)} ${f.severity.padEnd(6)} ${f.confidence.padEnd(6)} ${f.evidence[0] ?? ''}`);
    out.push('');
  }
  return out.join('\n');
}
```
Export `coverageLine`, `formatFindingsMarkdown`, `formatFindingsText` from both entries (browser-safe: no `node:` imports).

- [ ] **Step 4: Implement the CLI**

`packages/cli/src/commands/findings.ts`:
```ts
import { defineCommand } from 'citty';
import { formatFindingsMarkdown, formatFindingsText, type Severity } from '@flowerd/core';
import { readDocument, guarded, CliError } from '../io.ts';

const SEV = ['low', 'medium', 'high'] as const;
export default defineCommand({
  meta: { name: 'findings', description: 'Print cleanup findings for a schema document' },
  args: {
    schema: { type: 'string', required: true, description: 'Path to schema.json' },
    format: { type: 'string', default: 'text', description: 'text | md | json' },
    category: { type: 'string', default: 'cleanup', description: 'Finding category (cleanup)' },
    'min-severity': { type: 'string', default: 'low', description: 'low | medium | high' },
  },
  run: guarded((args: { schema: string; format: string; category: string; 'min-severity': string }) => {
    if (!['text', 'md', 'json'].includes(args.format)) throw new CliError(`invalid --format "${args.format}": use text, md or json`);
    if (args.category !== 'cleanup') throw new CliError(`invalid --category "${args.category}": only "cleanup" exists so far`);
    if (!SEV.includes(args['min-severity'] as Severity)) throw new CliError(`invalid --min-severity "${args['min-severity']}": use low, medium or high`);
    const doc = readDocument(args.schema);
    const minSeverity = args['min-severity'] as Severity;
    if (args.format === 'json') {
      const rows = doc.analysis.findings.filter((f) => f.category === 'cleanup' && SEV.indexOf(f.severity) >= SEV.indexOf(minSeverity));
      process.stdout.write(JSON.stringify(rows, null, 2) + '\n');
    } else process.stdout.write((args.format === 'md' ? formatFindingsMarkdown(doc, { minSeverity }) : formatFindingsText(doc, { minSeverity })) + '\n');
  }),
});
```

Register `findings` in `main.ts`. In `extract.ts`: add args `'no-stats': { type: 'boolean', default: false }`, `'unused-days'`, `'min-window-days'` (validate integers ≥ 1 like `--hub-threshold`), call `extractLiveWithStats(conn, { ...extract, stats: !args['no-stats'] })` for live mode, pass `stats` into `buildDocumentFromCatalog(catalog, analyzeOpts, stats)`, and extend the "wrote …" line with `, N findings`. In `analyze.ts`, add a line `Cleanup findings: <n> (high <h>, medium <m>, low <l>)` and the `coverageLine(doc)`.

- [ ] **Step 5: Run tests**

Run: `pnpm --filter @flowerd/core exec vitest run test/findings-format.test.ts && pnpm --filter flowerd test`
Expected: PASS.

- [ ] **Step 6: README**

Add a "Finding cleanup candidates" section: what is collected, read-only role requirements (statistics views need no table SELECT except column stats), replica caveat, `flowerd findings` examples (text, `--format md > findings.md`), and that findings are heuristics with confidence.

- [ ] **Step 7: Commit**

```bash
git add packages/core packages/cli README.md
git commit -m "feat(cli): flowerd findings and extract stats flags; shared findings formatter"
```

---

### Task 5: Synthetic usage statistics for fixtures

**Files:**
- Create: `packages/core/src/fixtures/syntheticStats.ts`
- Modify: `packages/core/scripts/write-fixtures.ts`, `packages/core/src/index.ts`, generated `packages/core/fixtures/synthetic-500.json`
- Test: `packages/core/test/synthetic-stats.test.ts`

**Interfaces:**
- Produces: `syntheticStats(catalog: Catalog, opts: { seed: number; collectedAt: string }): Stats` (root entry). The committed `synthetic-500.json` includes `stats` and cleanup findings.

- [ ] **Step 1: Write the failing test**

```ts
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
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @flowerd/core exec vitest run test/synthetic-stats.test.ts`
Expected: FAIL — `syntheticStats` missing.

- [ ] **Step 3: Implement**

`packages/core/src/fixtures/syntheticStats.ts` — seeded PRNG (reuse the mulberry32 from `synthetic.ts`); context `{ collectedAt, statsReset: collectedAt − 212 days, serverStartedAt: collectedAt − 20 days, inRecovery: false, serverVersionNum: 160004 }`; per table draw a profile with probabilities: active 70% (reads 100–100 000, writes 10–10 000, lastSeqScan within 2 days), static 10% (reads > 0, writes 0), write-only 6%, idle 8% (all zero), stale 6% (reads > 0, writes 0, lastSeqScan 150–600 days ago); hubs (tables with ≥ 8 inbound relationships, computed from the catalog's foreign keys) forced to active; liveRows from the table's rowEstimate (or 0 for idle with 30% chance); indexes: 85% scans > 0, 15% scans 0, sizeBytes 8 kB–400 MB log-uniform; columns: none (stage 2). Emit dates as ISO strings; keys sorted with `compareStrings`.

`write-fixtures.ts`: `write('synthetic-500.json', buildDocumentFromCatalog(cat, {}, syntheticStats(cat, { seed: 7, collectedAt: '2026-10-16T00:00:00Z' })))` with `cat = syntheticCatalog({ tables: 500, schemas: 6, seed: 7 })`.

- [ ] **Step 4: Run tests and regenerate**

Run: `pnpm --filter @flowerd/core exec vitest run test/synthetic-stats.test.ts && pnpm --filter @flowerd/core fixtures && pnpm test`
Expected: PASS; `synthetic-500.json` regenerated; existing explorer/e2e unit tests still pass (adjust any test that asserted the synthetic document has no stats).

- [ ] **Step 5: Commit**

```bash
git add packages/core
git commit -m "feat(core): deterministic synthetic usage statistics for the 500-table fixture"
```

---

### Task 6: Lens state, lens switcher and coverage banner

**Files:**
- Modify: `apps/explorer/app/utils/viewState.ts`, `apps/explorer/app/components/TopBar.vue`, `apps/explorer/app/pages/index.vue`, `apps/explorer/app/components/StatusStrip.vue`, `apps/explorer/app/assets/css/main.css`
- Create: `apps/explorer/app/components/LensSwitcher.vue`
- Test: `apps/explorer/test/viewState.test.ts`, `apps/explorer/test/LensSwitcher.test.ts`, `apps/explorer/test/StatusStrip.test.ts`

**Interfaces:**
- Produces: `ViewState.lens: 'structure' | 'cleanup'` (default `structure`, URL `lens=cleanup`); `LensSwitcher` props `{ lens; hasFindings: boolean }`, emits `change(lens)`; `StatusStrip` prop `coverage?: string | null` rendered as a separate line/segment when non-null. index.vue passes `coverageLine(doc)` (from `@flowerd/core/browser`) when `state.lens === 'cleanup'`.

- [ ] **Step 1: Failing tests**

`viewState.test.ts` additions:
```ts
it('lens defaults to structure and round-trips cleanup', () => {
  expect(parseViewState({}, known).state.lens).toBe('structure');
  const q = serializeViewState({ ...DEFAULT_VIEW, lens: 'cleanup' });
  expect(q).toEqual({ lens: 'cleanup' });
  expect(parseViewState(q, known).state.lens).toBe('cleanup');
  expect(parseViewState({ lens: 'bogus' }, known).state.lens).toBe('structure');
});
```
`LensSwitcher.test.ts` (happy-dom): renders a `role="radiogroup"` labelled "Lens" with two `role="radio"` buttons ("Structure", "Cleanup"); the active one has `aria-checked="true"`; clicking Cleanup emits `change` with `'cleanup'`; ArrowRight/ArrowLeft move between options and emit; when `hasFindings` is false the Cleanup option still works and shows a `title` "No findings in this document".
`StatusStrip.test.ts` addition: with `coverage: 'Usage counters cover 212 days (since 2026-03-18) · read from primary · PostgreSQL 16'` the text renders inside an element with `data-coverage`; with `null` nothing renders.

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm --filter @flowerd/explorer exec vitest run test/viewState.test.ts test/LensSwitcher.test.ts test/StatusStrip.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

`viewState.ts`: add `lens` to `ViewState` and `DEFAULT_VIEW` (`'structure'`), parse `s.lens = str(query['lens']) === 'cleanup' ? 'cleanup' : 'structure'`, serialize `if (s.lens !== 'structure') q['lens'] = s.lens`, and add `'lens'` to the exported list of view-state query parameters (used by the deep-link resume rule).

`LensSwitcher.vue`:
```vue
<script setup lang="ts">
const props = defineProps<{ lens: 'structure' | 'cleanup'; hasFindings: boolean }>();
const emit = defineEmits<{ change: [lens: 'structure' | 'cleanup'] }>();
const options = [{ id: 'structure', label: 'Structure' }, { id: 'cleanup', label: 'Cleanup' }] as const;
function key(e: KeyboardEvent) {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  e.preventDefault();
  const i = options.findIndex((o) => o.id === props.lens);
  const next = options[(i + (e.key === 'ArrowRight' ? 1 : options.length - 1)) % options.length]!;
  emit('change', next.id);
  (e.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-lens="${next.id}"]`)?.focus();
}
</script>
<template>
  <div class="lens" role="radiogroup" aria-label="Lens" @keydown="key">
    <button v-for="o in options" :key="o.id" type="button" role="radio" :data-lens="o.id" :aria-checked="lens === o.id" :tabindex="lens === o.id ? 0 : -1"
      :title="o.id === 'cleanup' && !hasFindings ? 'No findings in this document' : undefined" @click="emit('change', o.id)">{{ o.label }}</button>
  </div>
</template>
<style scoped>
.lens { display: inline-flex; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
.lens button { font: inherit; font-size: 12px; padding: 4px 10px; border: 0; background: var(--surface); color: var(--text-muted); cursor: pointer; }
.lens button[aria-checked="true"] { background: var(--accent-soft); color: var(--text); font-weight: 600; }
.lens button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
</style>
```
Place `<LensSwitcher>` in `TopBar.vue` (new props `lens`, `hasFindings`; emit `lens`) before the search button. In `index.vue`, wire `@lens="(l) => update({ lens: l })"` and pass `:coverage="state.lens === 'cleanup' ? coverageLine(doc) : null"` to `StatusStrip`. In `StatusStrip.vue`, render `<span v-if="coverage" class="coverage" data-coverage>{{ coverage }}</span>` (muted text, left of chips).

- [ ] **Step 4: Run tests, typecheck, lint**

Run: `pnpm --filter @flowerd/explorer exec vitest run test/viewState.test.ts test/LensSwitcher.test.ts test/StatusStrip.test.ts && pnpm --filter @flowerd/explorer typecheck && pnpm lint`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/explorer
git commit -m "feat(explorer): lens switcher (Structure | Cleanup) with coverage line in the status strip"
```

---

### Task 7: Cleanup lens on the map

**Files:**
- Create: `apps/explorer/app/utils/cleanupLens.ts`
- Modify: `apps/explorer/app/components/ClusterTile.vue`, `apps/explorer/app/components/MapView.vue`, `apps/explorer/app/assets/css/main.css`, `apps/explorer/test/contrast.test.ts`
- Test: `apps/explorer/test/cleanupLens.test.ts`, `apps/explorer/test/ClusterTile.test.ts`, `apps/explorer/test/MapView.test.ts`

**Interfaces:**
- Consumes: `doc.analysis.findings`, `doc.analysis.cleanupScore`, `doc.stats`; dismissed ids (`Set<string>`, empty until Task 10 provides them — accept a `dismissed` prop defaulting to an empty set now).
- Produces: `cleanupView(doc, dismissed: Set<string>): { score: Map<string, number>; ghost: Set<string>; byTable: Map<string, Finding[]>; hasStats: Set<string> }` (scores recomputed from non-dismissed findings via `cleanupScores`; `ghost` = tables with a non-dismissed finding of severity high AND confidence high; `hasStats` = tables present in `doc.stats.tables` after partition roll-up; when `doc.stats` is undefined, `hasStats` is empty and the map draws no hatching — hatching marks only tables missing from an otherwise stats-bearing document); `scoreBand(score: number): 0 | 1 | 2 | 3 | 4` (0 for 0, 1 ≤ 0.2, 2 ≤ 0.4, 3 ≤ 0.7, 4 above). `ClusterTile` new optional prop `cleanup?: { band: 0|1|2|3|4; ghost: boolean; noStats: boolean }`. MapView new props `lens` and `dismissed`.

- [ ] **Step 1: Failing tests**

`cleanupLens.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument } from '@flowerd/core/browser';
import { cleanupView, scoreBand } from '../app/utils/cleanupLens';

const doc = parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/synthetic-500.json'), 'utf8')));
describe('cleanupView', () => {
  it('ghosts only high/high findings and drops dismissed ones', () => {
    const v = cleanupView(doc, new Set());
    const ghost = [...v.ghost][0]!;
    expect(doc.analysis.findings.some((f) => f.subject.table === ghost && f.severity === 'high' && f.confidence === 'high')).toBe(true);
    const dismissed = new Set(doc.analysis.findings.filter((f) => f.subject.table === ghost).map((f) => f.id));
    const v2 = cleanupView(doc, dismissed);
    expect(v2.ghost.has(ghost)).toBe(false);
    expect(v2.score.get(ghost) ?? 0).toBe(0);
  });
  it('bands', () => { expect([0, 0.1, 0.3, 0.6, 1].map(scoreBand)).toEqual([0, 1, 2, 3, 4]); });
  it('no stats → hasStats empty', () => {
    const { stats: _s, ...rest } = doc;
    expect(cleanupView(rest as typeof doc, new Set()).hasStats.size).toBe(0);
  });
});
```
`ClusterTile.test.ts` additions: with `cleanup: { band: 4, ghost: true, noStats: false }` the tile root has classes `band-4` and `ghost` and contains `[data-badge="ghost"]` with a `<title>` "Cleanup candidate"; with `noStats: true` it has class `no-stats` and a hatch pattern fill; without `cleanup` none of those classes exist.
`MapView.test.ts` addition (fake layout client, synthetic doc): with `lens="cleanup"` at least one tile has class `ghost`; with `lens="structure"` none do; positions (`transform` attributes of tiles) are identical between the two lenses; cluster headers show a findings count `data-findings` when the lens is cleanup.

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm --filter @flowerd/explorer exec vitest run test/cleanupLens.test.ts test/ClusterTile.test.ts test/MapView.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

`apps/explorer/app/utils/cleanupLens.ts`:
```ts
import { partitionRoots, type Finding, type SchemaDocument } from '@flowerd/core/browser';

const W = { high: 1, medium: 0.6, low: 0.3 } as const;
export function scoreBand(score: number): 0 | 1 | 2 | 3 | 4 { return score <= 0 ? 0 : score <= 0.2 ? 1 : score <= 0.4 ? 2 : score <= 0.7 ? 3 : 4; }
export function cleanupView(doc: SchemaDocument, dismissed: Set<string>) {
  const score = new Map<string, number>(); const ghost = new Set<string>(); const byTable = new Map<string, Finding[]>();
  for (const f of doc.analysis.findings) {
    if (f.category !== 'cleanup' || dismissed.has(f.id)) continue;
    const t = f.subject.table;
    byTable.set(t, [...(byTable.get(t) ?? []), f]);
    score.set(t, Math.max(score.get(t) ?? 0, Math.round(W[f.severity] * W[f.confidence] * 100) / 100));
    if (f.severity === 'high' && f.confidence === 'high') ghost.add(t);
  }
  const hasStats = new Set<string>();
  if (doc.stats) { const roots = partitionRoots(doc.catalog); for (const id of Object.keys(doc.stats.tables)) hasStats.add(roots.get(id) ?? id); }
  return { score, ghost, byTable, hasStats };
}
```
`main.css`: tokens `--cleanup-1` … `--cleanup-4` (single warm hue, increasing saturation/darkness; light and dark variants in all theme blocks) used only as tile fills behind text that stays `--text` — add each pairing (`--text` on `--cleanup-n`, both themes) to `contrast.test.ts` with a 4.5:1 minimum. Hatch: an SVG `<pattern id="no-stats-hatch">` defined once in MapView's `<defs>`.

`ClusterTile.vue`: accept `cleanup`; root classes `band-${cleanup.band}`, `ghost`, `no-stats`; `.band-n rect.body { fill: var(--cleanup-n) }`; `.ghost rect.body { stroke-dasharray: 4 3; fill-opacity: 0.55 }`; ghost badge: a small ghost-shaped SVG path in the top-right corner with `<title>Cleanup candidate</title>`, `data-badge="ghost"`; `.no-stats rect.body { fill: url(#no-stats-hatch) }`.

`MapView.vue`: props `lens: 'structure' | 'cleanup'` and `dismissed: Set<string>` (default empty); `const cv = computed(() => props.lens === 'cleanup' ? cleanupView(props.doc, props.dismissed) : null)`; pass `:cleanup="cv ? { band: scoreBand(cv.score.get(t.id) ?? 0), ghost: cv.ghost.has(t.id), noStats: !!props.doc.stats && !cv.hasStats.has(t.id) && t.kind !== 'view' } : undefined"`; cluster header renders `data-findings` count = tiles in the cluster with any non-dismissed finding (only under the cleanup lens). Do not touch layout, scene cache keys, or tile ordering.

index.vue passes `:lens="state.lens"` and an empty `dismissed` set for now.

- [ ] **Step 4: Run tests, typecheck, lint; browser check**

Run the three test files, `pnpm --filter @flowerd/explorer typecheck`, `pnpm lint`. Browser: build or dev-serve with `synthetic-500.json`, open `/?lens=cleanup`, screenshot light and dark under a scratch directory (`cleanup-t7/`), read them: candidates stand out, text stays readable, ghosts are clearly different from merely-shaded tiles, nothing moved compared with `/`.

- [ ] **Step 5: Commit**

```bash
git add apps/explorer
git commit -m "feat(explorer): cleanup lens on the map — score shading, ghost tiles, findings counts"
```

---

### Task 8: Cleanup lens in the focus view

**Files:**
- Modify: `apps/explorer/app/components/TableBox.vue`, `apps/explorer/app/components/FocusView.vue`
- Test: `apps/explorer/test/TableBox.test.ts`, `apps/explorer/test/FocusView.test.ts`

**Interfaces:**
- Consumes: `cleanupView` (Task 7).
- Produces: `TableBox` optional props `ghost?: boolean`, `subtitle?: string | null`, `unusedIndexColumns?: Set<string>`. FocusView props `lens`, `dismissed`. Geometry (`tableSize`) is unchanged.

Layout stability: lenses never change layout, so the subtitle is drawn inside the existing header (it replaces the row-estimate text on the header's right side and truncates with an ellipsis); box sizes are identical under both lenses, and tests assert that.

- [ ] **Step 1: Failing tests**

`TableBox.test.ts` additions: with `ghost: true` the root has class `ghost` (dashed outline); with `subtitle: 'No reads since 2025-03-14'` an element `[data-subtitle]` shows that text and the row-estimate text is not rendered; with `unusedIndexColumns: new Set(['k'])` the `k` column row contains `[data-mark="unused-index"]` with `<title>Unused index</title>`.
`FocusView.test.ts` addition (fake layout client, synthetic doc, focus on a table that has an `unused-table` finding): under `lens="cleanup"` its box is `.ghost` (when high/high) and shows a subtitle derived from the strongest finding's first evidence line; under `lens="structure"` no `.ghost`, no `[data-subtitle]`; node `width`/`height`/`transform` are identical between lenses.

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm --filter @flowerd/explorer exec vitest run test/TableBox.test.ts test/FocusView.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

`FocusView.vue`: `const cv = computed(() => props.lens === 'cleanup' ? cleanupView(props.doc, props.dismissed) : null)`; per node: `ghost = cv?.ghost.has(id)`, `subtitle = cv?.byTable.get(id)?.[0]?.evidence[0] ?? null` (findings are already sorted strongest first), `unusedIndexColumns` = leading columns of indexes with a non-dismissed `unused-index` finding on that table. `TableBox.vue`: header right side shows `subtitle` (muted, truncated with ellipsis to the header width) instead of the row estimate when present; `.ghost rect.body { stroke-dasharray: 5 3; fill-opacity: 0.7 }`; unused-index mark: a small hollow circle-slash glyph at the row's right edge, before the type text.

- [ ] **Step 4: Run tests, typecheck, lint; browser check**

As in Task 7; screenshots of a focus view under both lenses in a scratch directory (`cleanup-t8/`); confirm identical positions.

- [ ] **Step 5: Commit**

```bash
git add apps/explorer
git commit -m "feat(explorer): cleanup lens in the focus view — ghost boxes, evidence subtitle, unused-index marks"
```

---

### Task 9: Inspector Health section

**Files:**
- Create: `apps/explorer/app/components/InspectorHealth.vue`
- Modify: `apps/explorer/app/components/InspectorTable.vue`, `apps/explorer/app/components/Inspector.vue` (pass `dismissed`, emit `dismiss`)
- Test: `apps/explorer/test/InspectorHealth.test.ts`

**Interfaces:**
- Produces: `InspectorHealth` props `{ doc: SchemaDocument; table: string; dismissed: Set<string> }`, emits `dismiss(findingId)`, `restore(findingId)`. Shows: the table's cleanup findings (severity, confidence, summary, every evidence line, a Dismiss/Restore button), and raw stats when `doc.stats` has the table (rolled-up for partition roots): reads (sequential / index), writes (inserted / updated / deleted), live and dead rows, last vacuum/autovacuum/analyze/autoanalyze, last sequential/index scan, plus the coverage line. When the document has no stats: "No usage statistics in this document." Rendered in InspectorTable under the cleanup lens and also under the structure lens (collapsed by default under structure, as a `<details>` titled "Health").

- [ ] **Step 1: Failing test**

`apps/explorer/test/InspectorHealth.test.ts`:
```ts
// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument } from '@flowerd/core/browser';
import InspectorHealth from '../app/components/InspectorHealth.vue';

const doc = parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/synthetic-500.json'), 'utf8')));
const f = doc.analysis.findings.find((x) => x.subject.kind === 'table')!;

describe('InspectorHealth', () => {
  it('lists findings with evidence and badges', () => {
    const w = mount(InspectorHealth, { props: { doc, table: f.subject.table, dismissed: new Set<string>() } });
    expect(w.text()).toContain('Health');
    expect(w.text()).toContain(f.summary);
    for (const e of f.evidence) expect(w.text()).toContain(e);
    expect(w.find(`[data-finding="${f.id}"] [data-severity="${f.severity}"]`).exists()).toBe(true);
    expect(w.find(`[data-finding="${f.id}"] [data-confidence="${f.confidence}"]`).exists()).toBe(true);
  });
  it('dismiss and restore', async () => {
    const w = mount(InspectorHealth, { props: { doc, table: f.subject.table, dismissed: new Set<string>() } });
    await w.find(`[data-finding="${f.id}"] button[data-action="dismiss"]`).trigger('click');
    expect(w.emitted('dismiss')?.[0]).toEqual([f.id]);
    const w2 = mount(InspectorHealth, { props: { doc, table: f.subject.table, dismissed: new Set([f.id]) } });
    expect(w2.find(`[data-finding="${f.id}"]`).text()).toContain('Dismissed');
    await w2.find(`[data-finding="${f.id}"] button[data-action="restore"]`).trigger('click');
    expect(w2.emitted('restore')?.[0]).toEqual([f.id]);
  });
  it('raw stats', () => {
    const w = mount(InspectorHealth, { props: { doc, table: f.subject.table, dismissed: new Set<string>() } });
    for (const label of ['Reads', 'Writes', 'Rows', 'Last vacuum']) expect(w.find(`[data-stat="${label}"]`).exists()).toBe(true);
    expect(w.text()).toMatch(/Usage counters cover/);
  });
  it('no stats', () => {
    const { stats: _s, ...noStats } = doc;
    const w = mount(InspectorHealth, { props: { doc: noStats as typeof doc, table: f.subject.table, dismissed: new Set<string>() } });
    expect(w.text()).toContain('No usage statistics in this document.');
    expect(w.find('[data-stat]').exists()).toBe(false);
  });
});
```

- [ ] **Step 2: Run to verify it fails** — `pnpm --filter @flowerd/explorer exec vitest run test/InspectorHealth.test.ts` → FAIL.

- [ ] **Step 3: Implement** `InspectorHealth.vue` with a definition list for raw stats; reuse `rolledUp` logic by importing `partitionRoots` and summing like core's rollup (small local helper, or export a browser-safe `rolledUpTableStats` from core in this task and use it — prefer exporting from core to avoid duplication; add it to `browser.ts`). Wire into `InspectorTable.vue` and pass `dismissed`/`dismiss`/`restore` through `Inspector.vue`.

- [ ] **Step 4: Run tests, typecheck, lint.**

- [ ] **Step 5: Commit**

```bash
git add apps/explorer packages/core
git commit -m "feat(explorer): inspector Health section with findings, evidence and raw usage statistics"
```

---

### Task 10: Findings panel and dismissals

**Files:**
- Create: `apps/explorer/app/components/FindingsPanel.vue`
- Modify: `apps/explorer/app/components/Panel.vue` (optional tabs), `apps/explorer/app/pages/index.vue`, `apps/explorer/app/composables/usePersonalState.ts`, `apps/explorer/app/components/MapView.vue`, `apps/explorer/app/components/FocusView.vue` (receive real `dismissed`)
- Test: `apps/explorer/test/FindingsPanel.test.ts`, `apps/explorer/test/usePersonalState.test.ts`, `apps/explorer/test/Panel.test.ts`

**Interfaces:**
- Produces: `PersonalState.dismissed: string[]` (persisted, fingerprint-keyed; `dismiss(id)`, `restore(id)`, `dismissedSet: ComputedRef<Set<string>>`); `Panel` optional prop `tabs?: Array<{ id: string; label: string; count?: number }>` with `activeTab` / `update:activeTab` and `role="tablist"` semantics; `FindingsPanel` props `{ doc; dismissed: Set<string>; clusterNames }`, emits `focus(tableId)`, `select(id)`, `dismiss(id)`, `restore(id)`. Right panel tabs: Inspector | Findings (count badge = visible non-dismissed cleanup findings). Selecting the Cleanup lens does not force the tab; clicking the Findings tab while on the Structure lens switches the lens to Cleanup (so the canvas matches the list).

- [ ] **Step 1: Failing tests**

`FindingsPanel.test.ts` (happy-dom, synthetic doc):
```ts
// - shows the coverage line at the top
// - groups findings under rule headings in the formatter's ORDER, each heading with a count
// - rows show subject id, summary, severity, confidence
// - "Minimum severity" select filters; "Include low confidence" checkbox toggles low-confidence rows (default on)
// - clicking a table row emits focus(subject.table) and select(subject.id); an index row emits focus(index table) and select(table id)
// - Dismiss emits dismiss(id); dismissed rows are hidden unless "Show dismissed" is checked, then show "Restore"
// - "Copy as Markdown" writes formatFindingsMarkdown(doc, { exclude: dismissed, minSeverity, includeLowConfidence }) to navigator.clipboard and shows "Copied"; clipboard failure shows a message
// - keyboard: the list is a single tab stop (roving tabindex); ArrowDown/ArrowUp move; Enter emits focus
```
`usePersonalState.test.ts` addition: `dismiss('unused-table:p.x')` persists under the fingerprint key; reload restores; `restore` removes; a different fingerprint starts with none.
`Panel.test.ts` addition: with `tabs`, renders `role="tablist"` with `role="tab"` buttons, `aria-selected`, ArrowLeft/Right switch tabs, `update:activeTab` emitted; without `tabs` behaves as today.

Review Focus 5 test (add to `FindingsPanel.test.ts` or a `index` integration test with MapView/FocusView stubs replaced by real components and the fake layout client): dismissing a finding removes it from the panel, removes the table's ghost/shading on the map and its subtitle in focus, and after re-mounting with the persisted state it stays dismissed.

- [ ] **Step 2: Run to verify they fail** → FAIL.

- [ ] **Step 3: Implement**

`usePersonalState.ts`: add `dismissed` to `PersonalState`, `EMPTY`, parsing (`strings(o.dismissed)`), save, `importFrom`, and expose `dismiss`, `restore`, `dismissedSet`. `Panel.vue`: optional tabs header replacing the title when `tabs` is set (keep the collapse toggle). `FindingsPanel.vue`: uses `coverageLine`, `formatFindingsMarkdown` from `@flowerd/core/browser`; group/filter logic local; list items `button` rows with `data-finding`; roving tabindex like the rail. `index.vue`: right Panel gets `:tabs="[{ id: 'inspector', label: 'Inspector' }, { id: 'findings', label: 'Findings', count: visibleCount }]"`, `activeTab` stored in personal state (`rightTab`), renders `FindingsPanel` for the findings tab with handlers: `focus` → `focus(table)`, `select` → `update({ sel })`, `dismiss`/`restore` → personal state; passes `personal.dismissedSet` to MapView, FocusView and Inspector. Clicking the Findings tab while `state.lens === 'structure'` calls `update({ lens: 'cleanup' })`.

- [ ] **Step 4: Run tests, typecheck, lint; browser check** with synthetic-500: open Findings, filter, dismiss a ghost table's finding and confirm the map updates, reload and confirm it stays dismissed, copy Markdown. Screenshots light/dark in a scratch directory (`cleanup-t10/`).

- [ ] **Step 5: Commit**

```bash
git add apps/explorer
git commit -m "feat(explorer): findings panel with filters, click-to-focus, dismissals and Markdown export"
```

---

### Task 11: End-to-end journey, budgets, docs

**Files:**
- Modify: `apps/explorer/e2e/journeys.spec.ts`, `apps/explorer/e2e/perf.spec.ts`, `README.md`, `docs/superpowers/specs/2026-10-16-flowerd-cleanup-lens-design.md` (status line → "implemented"), `docs/images/` (new screenshots)
- Test: the e2e suite

- [ ] **Step 1: Add the journey**

In `journeys.spec.ts`, on the synthetic site: switch to the Cleanup lens via the switcher (keyboard: Tab to the lens group, ArrowRight); assert the coverage line text "Usage counters cover"; assert at least one `.ghost` tile; open the Findings tab; click the first "Unused tables" row → URL has `view=focus&t=<that table>` and the focus box is `.ghost` with a `[data-subtitle]`; dismiss it → the box loses `.ghost`; reload → still not ghost; "Copy as Markdown" → clipboard text starts with "# Cleanup findings — synthetic" (grant clipboard permissions in the context); switch back to Structure → no `.ghost` anywhere and tile transforms equal those captured before switching.

- [ ] **Step 2: Budgets**

In `perf.spec.ts`, add: map first paint with `?lens=cleanup` stays under the same 1000 ms budget (median of 5); switching lens on the synthetic map causes 0 long tasks.

- [ ] **Step 3: Run**

Run: `pnpm --filter @flowerd/explorer e2e:build && pnpm --filter @flowerd/explorer e2e`
Expected: all journeys and budgets pass; report the numbers.

- [ ] **Step 4: Docs**

README: screenshots of the Cleanup lens (map and Findings panel, light and dark) under `docs/images/`, the "Finding cleanup candidates" section updated with the explorer workflow. Spec status line → "Status: implemented".

- [ ] **Step 5: Full verification and commit**

Run: `pnpm lint && pnpm typecheck && pnpm test && FLOWERD_ELK_TESTS=1 pnpm --filter @flowerd/explorer test`
Expected: all green.

```bash
git add apps/explorer README.md docs
git commit -m "test(explorer): cleanup lens journey and budgets; docs and screenshots"
```

---

## Self-review notes

- Spec §2 (stats collection, rules for the data) → Tasks 1–2; §3 (model, rules, confidence, score, evidence) → Task 3; §4 (CLI) → Task 4; §5.1 lenses → Task 6; §5.2 map → Task 7; §5.3 focus → Task 8; §5.4 inspector → Task 9; §5.5 panel and dismissals → Task 10; §5.6 coverage banner → Tasks 4 (text) and 6 (UI); §6 error handling → Tasks 2 (denied queries), 3 (no stats), 1 (passthrough); §7 testing → every task, synthetic stats in Task 5, e2e in Task 11. The streaming-replica Docker case from spec §7 is covered at the unit level (Task 3 replica branches) rather than with a real standby container; a real standby test is optional and may be added in Task 2 behind `FLOWERD_REPLICA_TESTS=1` if time allows.
- Plan clarification vs spec: `unused-table` and `write-only-table` are mutually exclusive; Task 3 Step 6 amends the spec text.
- Layout stability: Task 8 resolves the subtitle so box sizes don't change between lenses.
- Names used across tasks: `Stats`, `TableStats`, `Finding`, `extractLiveWithStats`, `cleanupFindings`, `cleanupScores`, `statsWindow`, `rolledUpTableStats`, `coverageLine`, `formatFindingsMarkdown`, `formatFindingsText`, `syntheticStats`, `cleanupView`, `scoreBand`, `LensSwitcher`, `InspectorHealth`, `FindingsPanel`, `PersonalState.dismissed`.
