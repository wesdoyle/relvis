export interface AnalyzeOptions { auditPatterns?: RegExp[]; hubThreshold?: number; hubPercentile?: number; clusterMinSchemaSize?: number; clusterMinSize?: number }
export const DEFAULT_AUDIT_PATTERNS = [/^(created|updated|modified|deleted|approved|assigned)_by(_id)?$/i, /^(owner|author)_id$/i];
export function resolveAnalyzeOptions(o: AnalyzeOptions): Required<AnalyzeOptions> {
  return { auditPatterns: o.auditPatterns ?? DEFAULT_AUDIT_PATTERNS, hubThreshold: o.hubThreshold ?? 8, hubPercentile: o.hubPercentile ?? 0.02, clusterMinSchemaSize: o.clusterMinSchemaSize ?? 25, clusterMinSize: o.clusterMinSize ?? 3 };
}
