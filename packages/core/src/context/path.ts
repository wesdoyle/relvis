import type { Relationship, SchemaDocument } from '../model/types.ts';
import { partitionRoots } from '../model/partitions.ts';
import { shortestPaths } from '../query/paths.ts';
import { compareStrings } from '../util/compare.ts';
import { resolveTable, shortNames, tableById } from './common.ts';
import { plural } from './format.ts';
import { impliedBetween } from './implied.ts';
import { explorerLink } from './links.ts';
import { ContextError, type ContextOptions, type Draft, type Item, type Section, type TruncationStep } from './types.ts';

/** The shortest path and up to two alternatives of the same length. */
const MAX_PATHS = 3;

/** How many shortest paths are enumerated before the audit ordering picks the ones to list. */
const CANDIDATE_PATHS = 12;

const EXTERNAL = ' (outside the extracted schemas)';

/**
 * The relationships in terms of partition roots, as the explorer's find-path view walks them: a partition's key counts
 * as its root's, and a key several partitions declare alike is kept once. They are handed over in id order, so the
 * one kept, and so the path that names it, is the same however the document lists them.
 */
function foldedRelationships(doc: SchemaDocument, parts: Map<string, string>): Relationship[] {
  const fold = (id: string): string => parts.get(id) ?? id;
  const seen = new Set<string>();
  const out: Relationship[] = [];
  for (const r of [...doc.analysis.relationships].sort((a, b) => compareStrings(a.id, b.id))) {
    const from = fold(r.from);
    const to = fold(r.to);
    const key = JSON.stringify([from, r.fromColumns, to, r.toColumns]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(from === r.from && to === r.to ? r : { ...r, from, to });
  }
  return out;
}

/**
 * The shortest join paths through declared foreign keys between two tables, each as an ordered list of join
 * conditions; when there is none, the answer says so and lists the relationships the column names imply instead.
 * Partition ids resolve to their root, and the partitions' keys are walked as the root's.
 */
export function pathDraft(doc: SchemaDocument, fromId: string, toId: string, o: ContextOptions, nearest: (q: string) => string[]): Draft {
  const from = resolveTable(doc, fromId, nearest);
  const to = resolveTable(doc, toId, nearest);
  const a = from.id;
  const b = to.id;
  if (a === b) throw new ContextError(`path needs two different tables (both resolve to ${a})`, 'bad-argument');
  const notes = [from.note, to.note].filter((n): n is string => n !== null);

  const parts = partitionRoots(doc.catalog);
  const relationships = foldedRelationships(doc, parts);
  // A route through an audit key (created_by, owner_id) is rarely the join wanted, so paths with fewer audit hops go
  // first; among equals the enumeration's relationship-id order stands. Enough candidates are enumerated for the
  // ordering to see every shortest path of an ordinary schema before the list is cut.
  const auditHops = (path: Relationship[]): number => path.filter((r) => r.audit).length;
  const paths = shortestPaths({ ...doc, analysis: { ...doc.analysis, relationships } }, a, b, { includeAudit: true, max: CANDIDATE_PATHS })
    .sort((x, y) => auditHops(x) - auditHops(y))
    .slice(0, MAX_PATHS);

  const sections: Section[] = [];
  if (paths.length) {
    // Walking order: each hop is read from the table the walk stands on, so a key is written against its direction
    // when the walk follows it from the many side.
    const walks = paths.map((path) => {
      const tables = [a];
      for (const r of path) tables.push(r.from === tables.at(-1) ? r.to : r.from);
      return { path, tables };
    });
    const tables = tableById(doc);
    const short = shortNames(tables, walks.flatMap((w) => w.tables));
    const hopLine = (node: string, next: string, r: Relationship): string => {
      const forward = r.from === node;
      const cardinality = r.fromCardinality === 'one' ? 'one→one' : forward ? 'many→one' : 'one→many';
      const [left, right] = forward ? [r.fromColumns, r.toColumns] : [r.toColumns, r.fromColumns];
      return `${short(node)}.${left.join('+')} = ${short(next)}.${right.join('+')} · ${cardinality}${r.fromOptional ? ', optional' : ''} · fk${r.audit ? ' · audit' : ''}`;
    };
    const items: Item[] = walks.map(({ path, tables: nodes }) => ({
      text: `${nodes.map((x) => (tables.has(x) ? x : `${x}${EXTERNAL}`)).join(' → ')} (${plural(path.length, 'hop')})`,
      detail: path.map((r, i) => hopLine(nodes[i]!, nodes[i + 1]!, r)),
      data: { tables: nodes, relationships: path.map((r) => r.id), hops: path.length },
    }));
    sections.push({ id: 'paths', title: `Join paths from ${a} to ${b} (shortest first)`, items, noun: 'alternative paths', min: 1 });
  } else {
    sections.push(
      { id: 'paths', title: `Join paths from ${a} to ${b} (shortest first)`, items: [{ text: `No path through declared foreign keys between ${a} and ${b}.` }], noun: 'alternative paths', min: 1 },
      {
        id: 'implied',
        title: 'Implied relationships (by column name, not declared; verify before joining)',
        items: [...impliedBetween(doc, a, b), ...impliedBetween(doc, b, a)].map((e) => ({
          text: `${e.from}.${e.column} ~ ${e.to}.${e.toColumn} · implied by column name, no foreign key`,
          data: { ...e, kind: 'implied' },
        })),
        noun: 'implied relationships',
      },
    );
  }
  if (notes.length) {
    const first = sections[0]!.items[0]!;
    first.detail = [...notes, ...(first.detail ?? [])];
  }

  const truncation: TruncationStep[] = [
    { section: 'paths', drop: 'items' },
    ...(sections.length > 1 ? [{ section: 'implied', drop: 'items' } as const] : []),
    { section: 'paths', drop: 'detail' },
  ];

  return {
    kind: 'path',
    args: { from: a, to: b },
    sections,
    explorerUrl: explorerLink({ path: `${a},${b}` }, o.siteUrl),
    fullQuery: `verdant context path ${a} ${b}`,
    truncation,
  };
}
