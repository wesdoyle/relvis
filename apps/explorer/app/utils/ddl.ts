import type { SchemaDocument } from '@flowerd/core/browser';

/** DDL excerpt rebuilt from the catalog model. It is for reading, not for executing. */
export function tableDdl(doc: SchemaDocument, tableId: string): string {
  const t = doc.catalog.tables.find((x) => x.id === tableId); if (!t) return '';
  const cols = doc.catalog.columns.filter((c) => c.table === tableId).sort((a, b) => a.ordinal - b.ordinal);
  const cons = doc.catalog.constraints.filter((k) => k.table === tableId);
  const pk = cons.find((k) => k.kind === 'primary');
  const lines = cols.map((c) => `  ${c.name} ${c.type}${c.identity ? ` GENERATED ${c.identity.toUpperCase()} AS IDENTITY` : ''}${c.generated ? ` GENERATED ALWAYS AS (${c.generated}) STORED` : ''}${c.default ? ` DEFAULT ${c.default}` : ''}${c.nullable ? '' : ' NOT NULL'}`);
  if (pk) lines.push(`  CONSTRAINT ${pk.name} PRIMARY KEY (${pk.columns.join(', ')})`);
  const kw = t.kind === 'view' ? 'VIEW' : t.kind === 'materialized_view' ? 'MATERIALIZED VIEW' : 'TABLE';
  const out = [`CREATE ${kw} ${t.id} (`, lines.join(',\n'), `)${t.partitionOf ? ` PARTITION OF ${t.partitionOf} ${t.partitionBound ?? ''}`.trimEnd() : ''};`];
  for (const k of cons) {
    if (k.kind === 'foreign' && k.references) {
      const r = k.references;
      out.push(`ALTER TABLE ${t.id} ADD CONSTRAINT ${k.name} FOREIGN KEY (${k.columns.join(', ')}) REFERENCES ${r.table} (${r.columns.join(', ')})${r.onDelete !== 'no action' ? ` ON DELETE ${r.onDelete.toUpperCase()}` : ''}${r.onUpdate !== 'no action' ? ` ON UPDATE ${r.onUpdate.toUpperCase()}` : ''};`);
    } else if (k.kind === 'unique') out.push(`ALTER TABLE ${t.id} ADD CONSTRAINT ${k.name} UNIQUE (${k.columns.join(', ')});`);
    else if ((k.kind === 'check' || k.kind === 'exclusion') && k.definition) out.push(`ALTER TABLE ${t.id} ADD CONSTRAINT ${k.name} ${k.definition};`);
  }
  for (const i of doc.catalog.indexes.filter((x) => x.table === tableId && !x.primary)) out.push(`${i.definition};`);
  return out.join('\n');
}
