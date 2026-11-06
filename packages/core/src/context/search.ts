import type { SchemaDocument } from '../model/types.ts';
import { search, type SearchIndex } from '../query/search.ts';
import { tableById } from './common.ts';
import { oneLine } from './format.ts';
import { explorerLink } from './links.ts';
import { ContextError, type ContextOptions, type Draft, type Item } from './types.ts';

/** How many hits an answer carries; the title says when the index had more. */
const SEARCH_LIMIT = 20;

/** `q` as a POSIX shell argument: single-quoted, with any single quote closed, escaped and reopened. */
const shellQuote = (q: string): string => `'${q.replace(/'/g, `'\\''`)}'`;

/**
 * The explorer palette's search over tables, columns and types, as the palette ranks it: an agent typing a name gets
 * the same first hit a person does. Each hit names its cluster so a result can be placed on the map; a column hit
 * names its type and table; a table hit carries the catalog kind, so a consumer can tell a view or partition apart.
 */
export function searchDraft(doc: SchemaDocument, index: SearchIndex, raw: string, o: ContextOptions): Draft {
  const query = raw.trim();
  if (!query) throw new ContextError('search needs a query', 'bad-argument');
  const columnType = new Map(doc.catalog.columns.map((c) => [`${c.table}.${c.name}`, c.type]));
  const tables = tableById(doc);
  // One hit past the limit tells whether the index had more, without a second search.
  const hits = search(index, query, SEARCH_LIMIT + 1);
  const items: Item[] = hits.slice(0, SEARCH_LIMIT).map((h) => {
    if (h.kind === 'type') return { text: `${h.id} · ${h.detail}`, data: { kind: h.kind, id: h.id } };
    const table = h.table ?? h.id;
    const cluster = doc.analysis.tableCluster[table] ?? null;
    const where = `cluster ${cluster ?? '(none)'}`;
    if (h.kind === 'column') {
      const type = columnType.get(h.id)!;
      return { text: `${h.id} · column ${type} in ${table} · ${where}`, data: { kind: h.kind, id: h.id, table, type, cluster } };
    }
    return { text: `${h.id} · ${h.detail} · ${where}`, data: { kind: tables.get(h.id)!.kind, id: h.id, cluster } };
  });
  const count = hits.length > SEARCH_LIMIT ? `first ${SEARCH_LIMIT} of more` : String(items.length);
  return {
    kind: 'search',
    args: { query },
    sections: [{ id: 'results', title: `Matches for "${oneLine(query)}" (${count})`, items, noun: 'matches' }],
    explorerUrl: explorerLink({ q: query }, o.siteUrl),
    fullQuery: `verdant context search ${shellQuote(query)}`,
    truncation: [{ section: 'results', drop: 'items' }],
  };
}
