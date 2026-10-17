import type { Relationship, SchemaDocument } from '@verdant/core/browser';
import type { EdgeMeta } from './focusLayout';

const short = (id: string) => id.slice(id.lastIndexOf('.') + 1);

/** "many-to-one, optional": the referencing side's cardinality and whether its reference is required. */
export function cardinalityText(r: Pick<Relationship, 'fromCardinality' | 'fromOptional'>): string {
  return `${r.fromCardinality === 'many' ? 'many-to-one' : 'one-to-one'}, ${r.fromOptional ? 'optional' : 'mandatory'}`;
}

/** Text of the hover tooltip for a drawn edge (spec 9.2): for a foreign key its constraint name, column pairs, cardinality and actions. */
export function edgeTooltip(doc: SchemaDocument, meta: EdgeMeta): { title: string; lines: string[] } {
  switch (meta.kind) {
    case 'fk': {
      const r = meta.rel!;
      const pairs = r.fromColumns.map((c, i) => `${short(r.from)}.${c} → ${short(r.to)}.${r.toColumns[i] ?? '?'}`);
      const refs = doc.catalog.constraints.find((k) => k.id === r.id)?.references;
      const actions = refs ? [`ON DELETE ${refs.onDelete.toUpperCase()} · ON UPDATE ${refs.onUpdate.toUpperCase()}`] : [];
      return { title: short(r.id), lines: [...pairs, cardinalityText(r), ...actions, ...(r.audit ? ['audit relationship'] : [])] };
    }
    case 'junction': return { title: short(meta.junction ?? ''), lines: [`many-to-many: ${short(meta.from)} ↔ ${short(meta.to)}`, 'collapsed junction table'] };
    case 'view': return { title: 'view dependency', lines: [`${short(meta.from)} reads from ${short(meta.to)}`] };
    case 'partition': return { title: 'partition', lines: [`${short(meta.from)} is a partition of ${short(meta.to)}`] };
    case 'inherit': return { title: 'inheritance', lines: [`${short(meta.from)} inherits from ${short(meta.to)}`] };
  }
}
