# flowerd cleanup lens design

Date: 2026-10-16
Status: implemented
Builds on: `2026-10-15-flowerd-design.md` (the base spec) and the hosted read-only connection work.

## 1. Purpose

Help an engineer find tables and indexes that are probably vestigial — unused, abandoned, or left over from migrations — and see that evidence directly on the diagram. This is the first of three design-health stages, in this order: cleanup, integrity, modelling quality. The engine and visuals built here are the base for the later two.

Success criteria:

- Pointing flowerd at a hosted database with a read-only role produces a ranked list of cleanup candidates, each with plain evidence ("no reads since 14 Mar 2025; 0 writes in 212 days; no foreign keys in or out").
- The map shows at a glance where candidates cluster, without moving any table.
- Every finding states its confidence and the evidence window, so a reader never mistakes a heuristic for a verdict.
- The same findings are available from the CLI as Markdown or JSON for tickets.

Out of scope for this spec: integrity and modelling rules (stages 2 and 3), query-log analysis via `pg_stat_statements`, automated DDL to drop anything.

## 2. Evidence: usage statistics in the document

### 2.1 What is collected

Live extraction adds an optional `stats` block. It is collected by default; `flowerd extract --no-stats` skips it. Dump extraction never has it.

`stats.context`:
- `collectedAt`: timestamp of extraction.
- `statsReset`: `pg_stat_database.stats_reset` for the current database (null if never reset).
- `serverStartedAt`: `pg_postmaster_start_time()`.
- `inRecovery`: `pg_is_in_recovery()` — true on a read replica.
- `serverVersionNum`: integer, to know whether `last_seq_scan`/`last_idx_scan` exist (PostgreSQL 16+).
- The window is not stored; `statsWindow(context)` derives it. Its start is the later of `statsReset` and, before PostgreSQL 15, `serverStartedAt` (counters did not survive restarts before 15). From 15 with no recorded reset, the start falls back to `serverStartedAt` and the window is marked a lower bound. Its length in days runs from the start to `collectedAt`.

`stats.tables[tableId]` from `pg_stat_user_tables` (plus `pg_class` for partitions folded later):
- `seqScan`, `idxScan` (null when not tracked), `lastSeqScan`, `lastIdxScan` (PG16+, else null).
- `insertedRows`, `updatedRows`, `deletedRows`, `liveRows`, `deadRows`, `modifiedSinceAnalyze`.
- `lastVacuum`, `lastAutovacuum`, `lastAnalyze`, `lastAutoanalyze`.

`stats.indexes[indexId]` from `pg_stat_user_indexes` + `pg_relation_size`:
- `scans`, `lastScan` (PG16+), `sizeBytes`.

`stats.columns[tableId.column]` from `pg_stats` (only for tables the role can SELECT; collected now, used in stage 2):
- `nullFraction`, `distinctEstimate`.

### 2.2 Rules for the data

- `stats` is excluded from the fingerprint (personal state survives re-extraction).
- `stats` is validated by the zod schema as optional; documents without it remain valid.
- Each stats query runs under its own savepoint (as the hosted-connection work does for catalog queries). A denied query records a `stats_query_denied` warning and leaves that part empty; findings that depend on it are not produced and the report says why.
- Partitions: stats are kept per partition and also summed onto the partition root (`partitionRoots`), because the diagram shows roots.

## 3. Findings engine

### 3.1 Model

`analysis.findings: Finding[]` where:

```ts
interface Finding {
  id: string;                 // `${rule}:${subjectId}`, stable across runs
  rule: CleanupRule;          // stage 1 rules below; later stages add their own
  category: 'cleanup' | 'integrity' | 'modelling';
  subject: { kind: 'table' | 'index' | 'view'; id: string };
  severity: 'high' | 'medium' | 'low';
  confidence: 'high' | 'medium' | 'low';
  summary: string;            // one sentence, plain language
  evidence: string[];         // short factual lines, each with its number and date
}
```

`analysis.cleanupScore: Record<tableId, number>` in 0–1, for map shading.

Findings are computed in `packages/core` (pure, deterministic, no I/O), run inside `analyze()`, stored in the document, and sorted by severity, confidence, then subject id.

### 3.2 Cleanup rules

Thresholds are options with defaults; CLI flags set them.

| Rule | Fires when | Severity | Needs stats |
|---|---|---|---|
| `unused-table` | No reads and no writes in the window, or on PG16+ the latest read (`lastSeqScan`/`lastIdxScan`) is older than `unusedDays` (default 90) and there are no writes (a table that is written but never read is `write-only-table` instead) | high | yes |
| `write-only-table` | Writes in the window but no reads | medium | yes |
| `static-table` | Reads but zero inserts/updates/deletes in the window, and the table is not referenced by foreign keys (referenced static tables are usually reference data) | low | yes |
| `empty-table` | `liveRows = 0`, no writes in the window, and the planner estimate agrees (`reltuples` ≤ 0 or unknown; for a partitioned table, every partition's), because a statistics reset zeroes `liveRows` but not `reltuples`. Without stats (or on a replica), `reltuples = 0` alone (for a partitioned table, every partition's `reltuples = 0`) | medium | partial |
| `orphan-table` | No foreign keys in or out, not referenced by any view, not a partition | low | no |
| `backup-named-table` | Name matches `_(old|bak|backup|copy|tmp|temp|archive|deprecated|legacy)(_|$)`, a `_v\d+$` suffix, or an embedded date (`\d{8}`, `\d{4}_\d{2}_\d{2}`) | medium | no |
| `unused-index` | `scans = 0` in the window; index is not primary, not unique, not backing a constraint | medium (high if `sizeBytes` > 100 MB) | yes |
| `dead-view` | Every relation the view depends on has an `unused-table` finding | medium | yes |

Confidence:
- `high`: window ≥ `minWindowDays` (default 30) on a primary (`inRecovery = false`).
- `medium`: window ≥ `minWindowDays` on a replica for read-based rules (reads counted on that replica only), or PG < 16 for `unused-table` (no last-scan times).
- `low`: window < `minWindowDays`.

Replicas: a hot standby does not count writes replayed from the primary, so its insert, update, delete and live-row counters are always 0. On a replica (`inRecovery = true`) the write-based rules (`write-only-table`, `static-table`, and the stats form of `empty-table`) are skipped rather than emitted, because their inputs carry no information there; `empty-table` falls back to the planner estimate (`reltuples = 0`) at `low` confidence, as without stats. `unused-table` on a replica rests on reads only: it fires when the table has no reads on that replica in the window (or, on PG16+, its latest read there is older than `unusedDays`), states no write counts, and carries the line "Read on this replica only; writes are not counted on replicas."

Score: `cleanupScore` = max over the table's findings of (severity weight × confidence weight), weights high 1.0 / medium 0.6 / low 0.3, so one strong signal is enough and weak signals do not add up to a false strong one.

### 3.3 Evidence lines

Every finding carries concrete, dated lines, for example:
- "No reads in 212 days (counters since 2026-03-18)." (on a replica: "No reads on this replica in 212 days (counters since 2026-03-18).")
- "Last read 2025-03-14 (583 days ago)." (PG16+)
- "0 rows inserted, updated or deleted in 212 days."
- "No foreign keys in or out; no views depend on it."
- "Name ends in `_old`."
- "Index `idx_x` never scanned; 1.2 GB."
- "Read on this replica only; writes are not counted on replicas."

## 4. CLI

- `flowerd extract` gains `--no-stats`, `--unused-days <n>`, `--min-window-days <n>`.
- `flowerd findings --schema <doc.json> [--format text|md|json] [--category cleanup] [--min-severity low|medium|high]` prints findings. Markdown groups by rule with a table per group and the coverage line at the top. Exit 0.
- `flowerd analyze` adds a one-line findings count per category.

## 5. Explorer

### 5.1 Lenses

A lens switcher in the top bar: **Structure** (today's view, default) and **Cleanup**. Lenses change colour and annotations only; they never change layout, so positions, cache keys and the map scene cache are unaffected. The active lens is URL state (`lens=cleanup`), and pushes history like other view state.

### 5.2 Map under the Cleanup lens

- Tile fill shaded by `cleanupScore` on a single-hue sequential scale (neutral at 0), readable in both themes (AA for text on tiles).
- Tiles with a high-confidence, high-severity finding use the "ghost" style: dashed outline, reduced fill opacity, and a small ghost badge.
- Cluster headers show the number of tables with findings.
- Tables with no stats (dump mode, denied stats) are drawn neutral with a hatched pattern, not as "clean".

### 5.3 Focus view under the Cleanup lens

- Ghost style on table boxes with high findings; a subtitle line under the header with the strongest evidence ("no reads since 14 Mar 2025").
- Unused indexes marked on the leading column's row with a small "unused index" mark.
- Edges unchanged.

### 5.4 Inspector

A **Health** section on table, index and view selections: the table's findings with severity and confidence, every evidence line, and the raw stats (reads, writes, rows, last vacuum/analyze, last scans).

### 5.5 Findings panel

A tab next to the inspector (the right panel gets tabs: Inspector | Findings):
- Coverage line at the top (§5.6).
- Findings grouped by rule, sorted by severity then confidence, each row: subject, summary, severity, confidence.
- Filters: category (cleanup only for now), minimum severity, include low confidence.
- Clicking a row focuses the subject (table or the index's table) and selects it.
- Dismiss per finding (kept in personal state under the fingerprint, like notes); dismissed findings hidden by default, with a "show dismissed" toggle; the map and focus styling ignore dismissed findings.
- Export: copy as Markdown (same format as `flowerd findings --format md`).
- Keyboard: the panel list is a single tab stop with arrow navigation, Enter focuses.

### 5.6 Coverage banner

Whenever the Cleanup lens is active, a single line in the status strip area: "Usage counters cover 212 days (since 2026-03-18) · read from primary · PostgreSQL 16". Variants: "read from a replica — writes are not counted", "no usage statistics in this document — structure-only findings shown", "counters cover 4 days — usage findings have low confidence".

## 6. Error handling

- Stats queries denied → warnings, missing parts listed in the extraction report and the coverage banner.
- Documents without stats → only structure rules run; the banner says so.
- Unknown stats fields in future documents are ignored by validation (passthrough) so older explorers keep working.

## 7. Testing

- Rule tests on hand-built documents for every rule, every confidence branch (primary/replica, PG15/PG16, short/long window), and score combination.
- Stats extraction against Docker `postgres:16-alpine`: create tables, run reads on some, writes on some, leave some idle, add an index that is never used and one that is; `pg_stat_force_next_flush()` before extracting; assert the stats and the resulting findings. One case on `postgres:15-alpine` to cover the no-last-scan path. One case against a streaming replica container to cover `inRecovery`.
- Fingerprint unchanged when only stats change.
- CLI `findings` output snapshot (text and Markdown) on a fixture.
- Explorer: component tests for lens styling, the Health section, the findings panel (grouping, filters, dismiss, click-to-focus, export, keyboard); one e2e journey on a generated site with a stats-bearing fixture; screenshots in both themes reviewed.
- Committed fixture: extend the synthetic generator with synthetic stats (deterministic by seed) so the lens has realistic data in e2e without a database.

## 8. Later stages (not built here)

- Integrity: implied foreign keys (ghost edges), foreign-key columns without an index, tables without a primary key, nullable foreign keys that are never null (`nullFraction = 0`), mismatched types across implied relationships.
- Modelling: polymorphic associations, EAV tables, wide tables, inconsistent id types, JSON-heavy tables.
- Baseline comparison: `flowerd extract --baseline previous.json` to compute activity between two extractions, removing the dependence on counter resets and replicas.
