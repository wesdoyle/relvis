import type { SchemaDocument } from '@flowerd/core/browser';

type Doc = SchemaDocument;
export type Selection =
  | { kind: 'table'; table: Doc['catalog']['tables'][number] }
  | { kind: 'column'; table: Doc['catalog']['tables'][number]; column: Doc['catalog']['columns'][number] }
  | { kind: 'relationship'; rel: Doc['analysis']['relationships'][number] }
  | { kind: 'cluster'; cluster: Doc['analysis']['clusters'][number] }
  | { kind: 'type'; type: Doc['catalog']['types'][number] }
  | null;

/**
 * Resolve a selection id. `rel:<relationship id>` is checked first because a relationship id has the same
 * `schema.table.name` shape as a column id. Plain relationship ids are still accepted as a last resort.
 */
export function resolveSelection(doc: Doc, sel: string | null): Selection {
  if (!sel) return null;
  const relById = (id: string) => doc.analysis.relationships.find((r) => r.id === id);
  if (sel.startsWith('rel:')) { const rel = relById(sel.slice(4)); return rel ? { kind: 'relationship', rel } : null; }
  const table = doc.catalog.tables.find((t) => t.id === sel); if (table) return { kind: 'table', table };
  const i = sel.lastIndexOf('.');
  if (i > 0) {
    const tid = sel.slice(0, i), cname = sel.slice(i + 1);
    const t = doc.catalog.tables.find((x) => x.id === tid);
    const column = doc.catalog.columns.find((c) => c.table === tid && c.name === cname);
    if (t && column) return { kind: 'column', table: t, column };
  }
  const rel = relById(sel); if (rel) return { kind: 'relationship', rel };
  const cluster = doc.analysis.clusters.find((c) => c.id === sel); if (cluster) return { kind: 'cluster', cluster };
  const type = doc.catalog.types.find((t) => t.id === sel); if (type) return { kind: 'type', type };
  return null;
}
