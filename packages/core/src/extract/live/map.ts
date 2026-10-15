import type { FkAction, TableKind } from '../../model/types.ts';
export function mapFkAction(code: string): FkAction {
  switch (code) { case 'r': return 'restrict'; case 'c': return 'cascade'; case 'n': return 'set null'; case 'd': return 'set default'; default: return 'no action'; }
}
export function mapMatch(code: string): 'simple' | 'full' | 'partial' {
  return code === 'f' ? 'full' : code === 'p' ? 'partial' : 'simple';
}
export function relkindToKind(relkind: string, isPartition: boolean): TableKind {
  if (relkind === 'p') return 'partitioned';
  if (relkind === 'v') return 'view';
  if (relkind === 'm') return 'materialized_view';
  if (relkind === 'f') return 'foreign';
  return isPartition ? 'partition' : 'table';
}
