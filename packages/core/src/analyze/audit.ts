export function isAuditColumn(name: string, patterns: RegExp[]): boolean { return patterns.some((p) => p.test(name)); }
