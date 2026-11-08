export * from './model/schema.ts';
export * from './model/types.ts';
export { fingerprint, canonicalJson } from './model/fingerprint.ts';
export { parseDocument, emptyAnalysis } from './model/document.ts';
export { partitionRoots } from './model/partitions.ts';
export { buildDocument } from './model/build.ts';
export { extractLive, extractLiveWithStats, LiveExtractError, type LiveExtractOptions } from './extract/live/index.ts';
export { checkConnection, type CheckReport } from './extract/live/check.ts';
export {
  resolveConnection, parseConnectionString, postgresOptions, connectionForChild, connectionLabel, connectionHint, sanitizeConnectionError,
  ConnectionConfigError, type ConnectionOptions, type ResolvedConnection, type SslMode,
} from './extract/live/connection.ts';
export { extractDump, DumpParseError } from './extract/dump/index.ts';
export type { ExtractOptions } from './extract/options.ts';
export { analyze, buildDocumentFromCatalog } from './analyze/index.ts';
export type { AnalyzeOptions } from './analyze/options.ts';
export { DEFAULT_AUDIT_PATTERNS } from './analyze/options.ts';
export { buildFkGraph } from './analyze/graph.ts';
export { cleanupFindings, cleanupScores, statsWindow, rolledUpTableStats, type CleanupOptions } from './findings/index.ts';
export { compareFindings, coverageLine, formatFindingsMarkdown, formatFindingsText, FINDING_RULE_ORDER, FINDING_RULE_TITLES, type FindingsFormatOptions } from './findings/format.ts';
export * from './query/index.ts';
export * from './context/index.ts';
export { syntheticCatalog } from './fixtures/synthetic.ts';
export { syntheticStats } from './fixtures/syntheticStats.ts';
export { maskCredentials } from './util/mask.ts';
export { compareStrings } from './util/compare.ts';
