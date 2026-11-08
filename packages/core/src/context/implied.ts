import type { SchemaDocument } from '../model/types.ts';
import { partitionRoots } from '../model/partitions.ts';
import { compareStrings } from '../util/compare.ts';
import { tableById } from './common.ts';

export interface ImpliedEdge {
  from: string;
  column: string;
  to: string;
  toColumn: string;
}

/**
 * `categories` → `category`, `statuses` → `status`, `users` → `user`; anything else is left as it is. The rules are
 * crude on purpose: a stem that is not a word (`sheep` → `shee`, `bus` → `bu`) matches no column, so a bad guess costs
 * nothing, while a missing rule would hide a real candidate.
 */
function singular(name: string): string {
  if (name.endsWith('ies')) return `${name.slice(0, -3)}y`;
  if (name.endsWith('ses')) return name.slice(0, -2);
  if (name.endsWith('s')) return name.slice(0, -1);
  return name;
}

/**
 * Columns of `from` that look like a reference to `to` by name alone: `<to>_id`, `<singular to>_id`, `<to>_<key>` or
 * `<singular to>_<key>`, where the key is `to`'s single primary-key column (or `id` when it has none), and that no
 * declared foreign key from `from` to `to` already covers. A partition's keys count as its root's, as everywhere in
 * these answers. The candidates come sorted by column name.
 *
 * This is a deliberately small naming heuristic that only stands in for a path the schema does not declare; the
 * integrity stage will replace it with properly inferred relationships.
 */
export function impliedBetween(doc: SchemaDocument, from: string, to: string): ImpliedEdge[] {
  const target = tableById(doc).get(to);
  if (!target) return [];
  const pk = doc.catalog.constraints.find((c) => c.table === to && c.kind === 'primary');
  const key = pk?.columns.length === 1 ? pk.columns[0]! : 'id';
  const stems = new Set([target.name, singular(target.name)]);
  const candidates = new Set([...stems].flatMap((stem) => [`${stem}_id`, `${stem}_${key}`]));

  const parts = partitionRoots(doc.catalog);
  const fold = (id: string): string => parts.get(id) ?? id;
  const declared = new Set(doc.catalog.constraints
    .filter((c) => c.kind === 'foreign' && c.references !== null && fold(c.table) === from && fold(c.references.table) === to)
    .flatMap((c) => c.columns));

  return doc.catalog.columns
    .filter((c) => c.table === from && candidates.has(c.name) && !declared.has(c.name))
    .map((c) => c.name)
    .sort(compareStrings)
    .map((column) => ({ from, column, to, toColumn: key }));
}
