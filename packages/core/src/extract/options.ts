export interface ExtractOptions { includeSchemas?: string[]; excludeSchemas?: string[] }
export const SYSTEM_SCHEMAS = ['pg_catalog', 'information_schema', 'pg_toast'];

export function resolveOptions(o: ExtractOptions): Required<ExtractOptions> {
  return { includeSchemas: o.includeSchemas ?? [], excludeSchemas: o.excludeSchemas ?? [] };
}

export function schemaAllowed(name: string, o: ExtractOptions): boolean {
  if (SYSTEM_SCHEMAS.includes(name) || name.startsWith('pg_toast') || name.startsWith('pg_temp')) return false;
  const r = resolveOptions(o);
  if (r.excludeSchemas.includes(name)) return false;
  if (r.includeSchemas.length > 0 && !r.includeSchemas.includes(name)) return false;
  return true;
}
