import { z } from 'zod';

const ts = z.string().nullable();
const num = z.number().nullable();

// passthrough: stats come from a live server and later collectors may add fields; older readers must not reject them.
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
  // subject.table is the table the subject belongs to (the table itself, the index's table, or the view id) so the explorer can focus it.
  subject: z.object({ kind: z.enum(['table', 'index', 'view']), id: z.string(), table: z.string() }),
  severity: SeveritySchema,
  confidence: SeveritySchema,
  summary: z.string(),
  evidence: z.array(z.string()),
});
