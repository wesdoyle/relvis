import type { Catalog, Column, Constraint, Table } from '../../src/index.ts';

export interface TableSpec { columns: string[]; pk?: string[]; unique?: string[][]; kind?: Table['kind']; rows?: number | null }
export interface CatalogSpec { tables: Record<string, TableSpec>; fks?: Array<[string, string, string?]> /* [from.col, to.col, name?] */ }

function split(ref: string): { table: string; column: string } {
  const i = ref.lastIndexOf('.');
  return { table: ref.slice(0, i), column: ref.slice(i + 1) };
}

export function makeCatalog(spec: CatalogSpec): Catalog {
  const tables: Table[] = []; const columns: Column[] = []; const constraints: Constraint[] = [];
  const schemas = new Set<string>();
  for (const [id, t] of Object.entries(spec.tables)) {
    const [schema, name] = id.split('.') as [string, string];
    schemas.add(schema);
    tables.push({ id, schema, name, kind: t.kind ?? 'table', comment: null, rowEstimate: t.rows ?? null, sizeBytes: null, partitionOf: null, partitionBound: null, inherits: [] });
    t.columns.forEach((c, i) => {
      const nullable = c.endsWith('?'); const col = nullable ? c.slice(0, -1) : c;
      columns.push({ table: id, ordinal: i + 1, name: col, type: 'integer', nullable, default: null, identity: null, generated: null, comment: null, sequence: null });
    });
    if (t.pk) constraints.push({ id: `${id}.${name}_pkey`, table: id, kind: 'primary', name: `${name}_pkey`, columns: t.pk, references: null, definition: null });
    (t.unique ?? []).forEach((u, i) => constraints.push({ id: `${id}.${name}_u${i}`, table: id, kind: 'unique', name: `${name}_u${i}`, columns: u, references: null, definition: null }));
  }
  (spec.fks ?? []).forEach(([from, to, name], i) => {
    const f = split(from); const t = split(to);
    const cname = name ?? `fk${i}`;
    constraints.push({ id: `${f.table}.${cname}`, table: f.table, kind: 'foreign', name: cname, columns: f.column.split('+'), references: { table: t.table, columns: t.column.split('+'), onDelete: 'no action', onUpdate: 'no action', match: 'simple', deferrable: false, initiallyDeferred: false }, definition: null });
  });
  return {
    database: { name: 'test', serverVersion: null, extractedAt: '2026-01-01T00:00:00Z', source: 'dump' },
    schemas: [...schemas].map((name) => ({ name, owner: null, comment: null })),
    tables, columns, constraints, indexes: [], types: [], sequences: [], viewDependencies: [], extraction: { warnings: [] },
  };
}
