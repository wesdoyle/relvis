import { partitionRoots, type Neighborhood, type NeighborhoodOptions, type Relationship, type SchemaDocument } from '@flowerd/core/browser';

/**
 * Adds pinned tables to a focus neighbourhood: a pinned table joins when it has a relationship to a table already in
 * the neighbourhood (and not beyond the depth otherwise), subject to the same hidden / audit / junction / view rules as
 * `neighborhood()`. A pin on a partition counts as its root, as everywhere else partitions are folded.
 */
export function withPinned(doc: SchemaDocument, nb: Neighborhood, pinned: Set<string>, o: Pick<NeighborhoodOptions, 'hidden' | 'includeAudit' | 'collapseJunctions' | 'includeViews'>, focus: string): Neighborhood {
  if (!pinned.size) return nb;
  const roots = partitionRoots(doc.catalog);
  const fold = (id: string) => (id === focus ? id : roots.get(id) ?? id);
  const hidden = new Set(o.hidden); hidden.delete(focus);
  const kinds = new Map(doc.catalog.tables.map((t) => [t.id, t.kind]));
  const fkTargets = new Set(doc.analysis.relationships.filter((r) => r.from !== r.to).map((r) => r.to));
  const collapsedJunctions = new Set(o.collapseJunctions ? doc.analysis.junctions.filter((j) => j.table !== focus && !fkTargets.has(j.table)).map((j) => j.table) : []);
  const eligible = new Set<string>();
  for (const p of pinned) {
    const id = fold(p);
    if (!kinds.has(id) || hidden.has(id) || hidden.has(p) || collapsedJunctions.has(id)) continue;
    const kind = kinds.get(id);
    if (!o.includeViews && (kind === 'view' || kind === 'materialized_view')) continue;
    eligible.add(id);
  }
  const present = new Set(nb.tables);
  const seen = new Set(nb.relationships.map((r) => JSON.stringify([r.from, r.fromColumns, r.to, r.toColumns])));
  const candidates: Relationship[] = [];
  for (const r of doc.analysis.relationships) {
    if (!(o.includeAudit || !r.audit) || hidden.has(r.from) || hidden.has(r.to)) continue;
    const from = fold(r.from), to = fold(r.to);
    if (hidden.has(from) || hidden.has(to) || from === to || collapsedJunctions.has(from) || collapsedJunctions.has(to)) continue;
    const key = JSON.stringify([from, r.fromColumns, to, r.toColumns]);
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(from === r.from && to === r.to ? r : { ...r, from, to });
  }
  // A pin joins through a relationship to a table already shown (or to a pin that has joined).
  const added: string[] = [];
  for (let grew = true; grew;) {
    grew = false;
    for (const r of candidates) {
      const a = present.has(r.from), b = present.has(r.to);
      if (a === b) continue;
      const other = a ? r.to : r.from;
      if (!eligible.has(other)) continue;
      present.add(other); added.push(other); grew = true;
    }
  }
  if (!added.length) return nb;
  // Only relationships that touch a pinned table that joined: nothing is added between tables that were already shown.
  const joined = new Set(added);
  const extra = candidates.filter((r) => present.has(r.from) && present.has(r.to) && (joined.has(r.from) || joined.has(r.to)));
  return { ...nb, tables: [...nb.tables, ...added], relationships: [...nb.relationships, ...extra] };
}
