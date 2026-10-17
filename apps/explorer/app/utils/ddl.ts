import type { SchemaDocument } from '@verdant/core/browser';

/**
 * Key words PostgreSQL reserves (SQL Key Words appendix, PostgreSQL column: "reserved" and "reserved (can be function
 * or type)"; kwlist.h RESERVED_KEYWORD and TYPE_FUNC_NAME_KEYWORD as of PostgreSQL 17). An identifier spelled like one
 * must be quoted; non-reserved key words are valid names as they are.
 */
const RESERVED = new Set([
  'all', 'analyse', 'analyze', 'and', 'any', 'array', 'as', 'asc', 'asymmetric', 'both', 'case', 'cast', 'check',
  'collate', 'column', 'constraint', 'create', 'current_catalog', 'current_date', 'current_role', 'current_time',
  'current_timestamp', 'current_user', 'default', 'deferrable', 'desc', 'distinct', 'do', 'else', 'end', 'except',
  'false', 'fetch', 'for', 'foreign', 'from', 'grant', 'group', 'having', 'in', 'initially', 'intersect', 'into',
  'lateral', 'leading', 'limit', 'localtime', 'localtimestamp', 'not', 'null', 'offset', 'on', 'only', 'or', 'order',
  'placing', 'primary', 'references', 'returning', 'select', 'session_user', 'some', 'symmetric', 'system_user',
  'table', 'then', 'to', 'trailing', 'true', 'union', 'unique', 'user', 'using', 'variadic', 'when', 'where', 'window',
  'with',
  // reserved (can be function or type)
  'authorization', 'binary', 'collation', 'concurrently', 'cross', 'current_schema', 'freeze', 'full', 'ilike',
  'inner', 'is', 'isnull', 'join', 'left', 'like', 'natural', 'notnull', 'outer', 'overlaps', 'right', 'similar',
  'tablesample', 'verbose',
]);

/** Quote an identifier unless it is a plain lower-case name that is not a reserved word. */
export function quoteIdent(name: string): string {
  return /^[a-z_][a-z0-9_$]*$/.test(name) && !RESERVED.has(name) ? name : `"${name.replace(/"/g, '""')}"`;
}

/** DDL excerpt rebuilt from the catalog model. It is for reading, not for executing. */
export function tableDdl(doc: SchemaDocument, tableId: string): string {
  const t = doc.catalog.tables.find((x) => x.id === tableId); if (!t) return '';
  const byId = new Map(doc.catalog.tables.map((x) => [x.id, x]));
  const qualified = (id: string) => {
    const x = byId.get(id);
    if (x) return `${quoteIdent(x.schema)}.${quoteIdent(x.name)}`;
    const i = id.indexOf('.');
    return i < 0 ? quoteIdent(id) : `${quoteIdent(id.slice(0, i))}.${quoteIdent(id.slice(i + 1))}`;
  };
  const list = (names: string[]) => names.map(quoteIdent).join(', ');
  const me = qualified(t.id);
  const cols = doc.catalog.columns.filter((c) => c.table === tableId).sort((a, b) => a.ordinal - b.ordinal);
  const cons = doc.catalog.constraints.filter((k) => k.table === tableId);
  const pk = cons.find((k) => k.kind === 'primary');
  const out: string[] = [];
  if (t.kind === 'view' || t.kind === 'materialized_view') {
    out.push('-- view definition not captured in the schema document');
    out.push(`-- columns: ${cols.map((c) => quoteIdent(c.name)).join(', ')}`);
    out.push(`CREATE ${t.kind === 'view' ? 'VIEW' : 'MATERIALIZED VIEW'} ${me} AS ...;`);
  } else if (t.partitionOf) {
    out.push(`CREATE TABLE ${me} PARTITION OF ${qualified(t.partitionOf)}${t.partitionBound ? ` ${t.partitionBound}` : ''};`);
  } else {
    const lines = cols.map((c) => `  ${quoteIdent(c.name)} ${c.type}${c.identity ? ` GENERATED ${c.identity.toUpperCase()} AS IDENTITY` : ''}${c.generated ? ` GENERATED ALWAYS AS (${c.generated}) STORED` : ''}${c.default ? ` DEFAULT ${c.default}` : ''}${c.nullable ? '' : ' NOT NULL'}`);
    if (pk) lines.push(`  CONSTRAINT ${quoteIdent(pk.name)} PRIMARY KEY (${list(pk.columns)})`);
    out.push(`CREATE TABLE ${me} (`, lines.join(',\n'), ');');
  }
  const add = (k: { name: string }, body: string) => out.push(`ALTER TABLE ${me} ADD CONSTRAINT ${quoteIdent(k.name)} ${body};`);
  for (const k of cons) {
    if (k.kind === 'foreign' && k.references) {
      const r = k.references;
      add(k, `FOREIGN KEY (${list(k.columns)}) REFERENCES ${qualified(r.table)} (${list(r.columns)})${r.match === 'full' ? ' MATCH FULL' : ''}${r.onDelete !== 'no action' ? ` ON DELETE ${r.onDelete.toUpperCase()}` : ''}${r.onUpdate !== 'no action' ? ` ON UPDATE ${r.onUpdate.toUpperCase()}` : ''}${r.deferrable ? ' DEFERRABLE' : ''}${r.initiallyDeferred ? ' INITIALLY DEFERRED' : ''}`);
    } else if (k.kind === 'unique') add(k, `UNIQUE (${list(k.columns)})`);
    else if ((k.kind === 'check' || k.kind === 'exclusion') && k.definition) add(k, k.definition);
  }
  const backing = new Set(cons.filter((k) => k.kind === 'primary' || k.kind === 'unique' || k.kind === 'exclusion').map((k) => k.name));
  for (const i of doc.catalog.indexes.filter((x) => x.table === tableId && !x.primary && !backing.has(x.name))) out.push(`${i.definition};`);
  return out.join('\n');
}
