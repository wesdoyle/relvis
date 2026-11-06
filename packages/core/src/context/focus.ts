import type { Index, Relationship, SchemaDocument } from '../model/types.ts';
import { partitionRoots } from '../model/partitions.ts';
import { neighborhood } from '../query/neighborhood.ts';
import { compareStrings } from '../util/compare.ts';
import { compareFindings } from '../findings/format.ts';
import { byImportance, foldedSizes, resolveTable, tableById } from './common.ts';
import { oneLine, plural, rowsText, sizeText } from './format.ts';
import { explorerLink } from './links.ts';
import type { ContextOptions, Draft, Item, Section, TruncationStep } from './types.ts';

/** The neighbourhood is never capped: the budget decides what an answer leaves out, and reports it. */
const NO_CAP = Number.POSITIVE_INFINITY;

const HOP_TITLES: Record<number, string> = { 1: 'Direct relations', 2: '2 hops away', 3: '3 hops away' };
const HOP_NOUNS: Record<number, string> = { 1: 'direct relations', 2: 'tables 2 hops away', 3: 'tables 3 hops away' };

/** Direct relations kept whatever the budget: an answer about a table always names what it is joined to most. */
const MIN_DIRECT = 5;

/**
 * The key list of an index definition: the text inside its first parenthesis, up to the matching close. Quoted
 * identifiers and string literals are skipped, so a parenthesis inside one neither opens nor ends the list. Null when
 * the definition has no balanced list.
 */
function keyList(definition: string): string | null {
  let depth = 0;
  let start = -1;
  let quote: string | null = null;
  for (let i = 0; i < definition.length; i++) {
    const ch = definition[i]!;
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === '\'') quote = ch;
    else if (ch === '(') {
      if (depth++ === 0) start = i + 1;
    } else if (ch === ')' && depth > 0 && --depth === 0) return definition.slice(start, i);
  }
  return null;
}

function indexLine(i: Index): string {
  const columns = i.columns.join(', ');
  // The column list of an expression index leaves the expressions out, so its keys are read from the definition.
  const keys = i.expressions ? oneLine(keyList(i.definition) ?? columns) : columns;
  return `${i.name}: ${i.unique ? 'unique ' : ''}${i.method} (${keys})${i.predicate ? ` where ${oneLine(i.predicate)}` : ''}`;
}

/**
 * Everything about one table: the table, its columns, keys and indexes, the tables within `depth` hops grouped by
 * distance, and its findings. A partition id resolves to its root, and partitions are folded into their root
 * throughout, as the explorer's focus view folds them.
 *
 * Each relationship is written once in the whole answer: under the table it leaves, or under the table it points to
 * when it leaves the focus table. The focus table's own self references are listed with its keys. View dependencies
 * follow the same rule, under the view unless the view is the focus.
 */
export function focusDraft(doc: SchemaDocument, table: string, depth: 1 | 2 | 3, o: ContextOptions, nearest: (q: string) => string[]): Draft {
  const { id, note } = resolveTable(doc, table, nearest);
  const tables = tableById(doc);
  const t = tables.get(id)!;
  const parts = partitionRoots(doc.catalog);
  const { partitionsOf, rowsOf, bytesOf } = foldedSizes(doc, parts);

  const cluster = doc.analysis.tableCluster[id] ?? null;
  const rows = rowsOf(t);
  const bytes = bytesOf(t);
  const partitions = partitionsOf(id).length;
  const headDetail = [
    ...(note ? [note] : []),
    ...(t.comment ? [`— ${oneLine(t.comment)}`] : []),
    ...(t.kind === 'partitioned' || partitions ? [plural(partitions, 'partition')] : []),
  ];
  const head: Item = {
    text: `${id} · ${t.kind.replace('_', ' ')} in schema ${t.schema} · cluster ${cluster ?? '(none)'} · ${rowsText(rows)} · ${sizeText(bytes)}`,
    ...(headDetail.length ? { detail: headDetail } : {}),
    data: { id, kind: t.kind, schema: t.schema, cluster, comment: t.comment, partitions, rowEstimate: rows, sizeBytes: bytes },
  };

  const columns: Item[] = doc.catalog.columns
    .filter((c) => c.table === id)
    .sort((a, b) => a.ordinal - b.ordinal || compareStrings(a.name, b.name))
    .map((c) => {
      const detail = [
        ...(c.default !== null ? [`default ${oneLine(c.default)}`] : []),
        ...(c.identity ? [`identity ${c.identity}`] : []),
        ...(c.generated ? [`generated ${oneLine(c.generated)}`] : []),
        ...(c.comment ? [`— ${oneLine(c.comment)}`] : []),
      ];
      return { text: `${c.name} ${c.type}${c.nullable ? '' : ' NOT NULL'}`, ...(detail.length ? { detail } : {}), data: { name: c.name, type: c.type, nullable: c.nullable } };
    });

  // Relationships are handed over in id order: where several partitions declare the same key the neighbourhood keeps
  // the first, and the one kept must not depend on how the document happens to list them.
  const relationships = [...doc.analysis.relationships].sort((a, b) => compareStrings(a.id, b.id));
  const n = neighborhood({ ...doc, analysis: { ...doc.analysis, relationships } }, id, { depth, cap: NO_CAP, hidden: new Set(), includeAudit: true, collapseJunctions: false, includeViews: true });
  const inside = new Set(n.tables);
  const joins = [...n.relationships].sort((a, b) => compareStrings(a.id, b.id));

  // View dependencies as the neighbourhood links them: partitions folded to their root, each pair once, both ends inside.
  const fold = (x: string): string => parts.get(x) ?? x;
  const reads = [...new Map(doc.catalog.viewDependencies
    .map((v) => ({ view: fold(v.view), references: fold(v.references) }))
    .filter((v) => v.view !== v.references && inside.has(v.view) && inside.has(v.references))
    .map((v) => [JSON.stringify([v.view, v.references]), v])).values()]
    .sort((a, b) => compareStrings(a.view, b.view) || compareStrings(a.references, b.references));

  const adjacent = new Map<string, string[]>();
  const link = (a: string, b: string): void => {
    adjacent.set(a, [...(adjacent.get(a) ?? []), b]);
    adjacent.set(b, [...(adjacent.get(b) ?? []), a]);
  };
  for (const r of joins) if (r.from !== r.to) link(r.from, r.to);
  for (const v of reads) link(v.view, v.references);
  const hop = new Map<string, number>([[id, 0]]);
  for (let frontier = [id], d = 1; frontier.length; d++) {
    const next: string[] = [];
    for (const from of frontier) {
      for (const to of adjacent.get(from) ?? []) {
        if (hop.has(to)) continue;
        hop.set(to, d);
        next.push(to);
      }
    }
    frontier = next;
  }

  // A bare table name is ambiguous when two tables of the neighbourhood share it across schemas; those keep their schema.
  // A table outside the extracted schemas (an FK target the schema filter left out) is not in the catalog and keeps
  // its full id, and does not make a name of the catalog's ambiguous.
  const nameCount = new Map<string, number>();
  for (const x of n.tables) {
    const name = tables.get(x)?.name;
    if (name !== undefined) nameCount.set(name, (nameCount.get(name) ?? 0) + 1);
  }
  const short = (x: string): string => {
    const name = tables.get(x)?.name;
    return name !== undefined && nameCount.get(name) === 1 ? name : x;
  };
  const joinLine = (r: Relationship): string =>
    `${short(r.from)}.${r.fromColumns.join('+')} → ${short(r.to)}.${r.toColumns.join('+')} · ${r.fromCardinality === 'many' ? 'many→one' : 'one→one'}${r.fromOptional ? ', optional' : ''} · fk${r.audit ? ' · audit' : ''}`;

  const lines = new Map<string, string[]>();
  const under = (x: string, line: string): void => { lines.set(x, [...(lines.get(x) ?? []), line]); };
  const selfReferences: Relationship[] = [];
  for (const r of joins) {
    if (r.from === id && r.to === id) selfReferences.push(r);
    else under(r.from === id ? r.to : r.from, joinLine(r));
  }
  for (const v of reads) if (v.view !== id) under(v.view, `view reads from ${short(v.references)}`);
  for (const v of reads) if (v.view === id) under(v.references, `read by view ${short(id)}`);

  const constraints = doc.catalog.constraints.filter((c) => c.table === id).sort((a, b) => compareStrings(a.name, b.name) || compareStrings(a.id, b.id));
  const keys: Item[] = [
    ...constraints.filter((c) => c.kind === 'primary').map((c) => ({ text: `primary key (${c.columns.join(', ')})`, data: { kind: c.kind, name: c.name } })),
    ...constraints.filter((c) => c.kind === 'unique').map((c) => ({ text: `unique ${c.name} (${c.columns.join(', ')})`, data: { kind: c.kind, name: c.name } })),
    ...constraints.filter((c) => c.kind === 'check' || c.kind === 'exclusion').map((c) => ({ text: `${c.kind} ${c.name}: ${c.definition !== null ? oneLine(c.definition) : c.columns.join(', ')}`, data: { kind: c.kind, name: c.name } })),
    ...selfReferences.map((r) => ({ text: `self reference (${r.fromColumns.join(', ')}) → (${r.toColumns.join(', ')})`, data: { kind: 'self-reference', columns: r.fromColumns, references: r.toColumns } })),
  ];

  // Only the root's own indexes: on PostgreSQL 11 and later they cascade to every partition, so a partition's index is
  // either one of these or a local extra. Findings about a partition's index are shown with the root nonetheless.
  const indexes: Item[] = doc.catalog.indexes
    .filter((i) => i.table === id && !i.primary)
    .sort((a, b) => compareStrings(a.name, b.name) || compareStrings(a.id, b.id))
    .map((i) => ({ text: indexLine(i), data: { name: i.name, unique: i.unique, method: i.method } }));

  const junctions = new Map(doc.analysis.junctions.map((j) => [j.table, j]));
  const related = (distance: number): Item[] => [...hop].filter(([, d]) => d === distance).map(([x]) => x).sort(byImportance(doc)).map((x) => {
    const j = junctions.get(x);
    // The kind stays the catalog's so a consumer filtering on tables keeps junctions; the junction role is its own field.
    const kind = tables.get(x)?.kind ?? 'external';
    const label = j ? ` (junction ${j.left} ↔ ${j.right})`
      : kind === 'view' || kind === 'materialized_view' ? ` (${kind.replace('_', ' ')})`
      : kind === 'external' ? ' (outside the extracted schemas)' : '';
    const detail = lines.get(x);
    return {
      text: `${x}${label}`,
      ...(detail ? { detail } : {}),
      data: { id: x, kind, ...(j ? { junction: { left: j.left, right: j.right } } : {}), cluster: doc.analysis.tableCluster[x] ?? null, hop: distance },
    };
  });

  const sections: Section[] = [
    { id: 'table', title: id, items: [head], noun: 'tables', min: 1 },
    { id: 'columns', title: `Columns (${columns.length})`, items: columns, noun: 'columns', min: columns.length },
    { id: 'keys', title: 'Keys and constraints', items: keys, noun: 'constraints', min: keys.length },
    { id: 'indexes', title: `Indexes (${indexes.length})`, items: indexes, noun: 'indexes' },
  ];
  for (let distance = 1; distance <= depth; distance++) {
    const items = related(distance);
    // The direct relations are always answered, even with "(none)"; a farther group appears only when it has members.
    if (distance === 1 || items.length) sections.push({ id: `hop${distance}`, title: `${HOP_TITLES[distance]} (${items.length})`, items, noun: HOP_NOUNS[distance]!, ...(distance === 1 ? { min: MIN_DIRECT } : {}) });
  }

  // A finding on a partition or one of its indexes belongs to the root the partition folds to. Two findings on one
  // subject can tie on severity and confidence, so the finding id settles the order.
  const findings = doc.analysis.findings.filter((f) => fold(f.subject.table) === id).sort((a, b) => compareFindings(a, b) || compareStrings(a.id, b.id));
  if (findings.length) {
    sections.push({
      id: 'findings',
      title: `Findings (${findings.length})`,
      noun: 'findings',
      items: findings.map((f) => ({
        text: `${f.rule} · severity ${f.severity} · confidence ${f.confidence} — ${oneLine(f.summary)}${f.subject.id !== id ? ` (${f.subject.id})` : ''}`,
        ...(f.evidence.length ? { detail: f.evidence.map(oneLine) } : {}),
        data: { id: f.id, rule: f.rule, severity: f.severity, confidence: f.confidence },
      })),
    });
  }

  // Farthest tables go first, and a direct relation's join lines (the useful part of it) go only once the floor of
  // direct relations is reached. The engine rejects a step for a section the draft does not have, so only present ones
  // are named.
  const present = new Set(sections.map((s) => s.id));
  const truncation = ([
    { section: 'findings', drop: 'detail' },
    ...[3, 2, 1].map((d) => ({ section: `hop${d}`, drop: 'items' })),
    { section: 'hop1', drop: 'detail' },
    { section: 'indexes', drop: 'items' },
    { section: 'columns', drop: 'detail' },
    { section: 'findings', drop: 'items' },
  ] as TruncationStep[]).filter((s) => present.has(s.section));

  return {
    kind: 'focus',
    args: { table: id, depth },
    sections,
    explorerUrl: explorerLink({ view: 'focus', t: id, ...(depth !== 1 ? { d: String(depth) } : {}) }, o.siteUrl),
    fullQuery: `verdant context focus ${id} --depth ${depth}`,
    truncation,
  };
}
