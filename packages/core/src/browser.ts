// Browser-safe entry (@verdant/core/browser): no Node built-ins, database drivers, SQL parsers or Louvain.
// Guarded by test/browser-entry.test.ts.
export * from './model/schema.ts';
export * from './model/types.ts';
export { parseDocument, emptyAnalysis } from './model/document.ts';
export { partitionRoots } from './model/partitions.ts';
export { statsWindow } from './findings/window.ts';
export { rolledUpTableStats } from './findings/rollup.ts';
export { cleanupScores } from './findings/score.ts';
export { compareFindings, coverageLine, formatFindingsMarkdown, formatFindingsText, FINDING_RULE_ORDER, FINDING_RULE_TITLES, type FindingsFormatOptions } from './findings/format.ts';
export type { CleanupOptions } from './findings/cleanup.ts';
export * from './query/index.ts';
export * from './context/index.ts';
export { compareStrings } from './util/compare.ts';
export { maskCredentials } from './util/mask.ts';
