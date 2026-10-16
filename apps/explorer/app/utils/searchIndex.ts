import fuzzysort, { type Prepared } from 'fuzzysort';
import { compareStrings, partitionRoots, type SchemaDocument } from '@flowerd/core/browser';

export interface SearchHit { kind: 'table' | 'column' | 'type'; id: string; table?: string; label: string; detail: string; score: number }
interface Entry {
  kind: SearchHit['kind']; id: string; table?: string; label: string; detail: string;
  lowerLabel: string; lowerComment: string; lowerType: string; importance: number;
  /** Partition relations and their columns: reachable by exact match only, so 55 sibling partitions do not flood results. */
  partition: boolean;
  /** Fuzzy target: the column name for columns (a table-part-only match must not rank columns), the id otherwise. */
  short: Prepared;
  /** Fuzzy target for dotted queries: the full label. */
  full: Prepared;
}
export interface SearchIndex { entries: Entry[]; /** Non-partition entries, the only fuzzy candidates. */ pool: Entry[] }

export function buildSearchIndex(doc: SchemaDocument): SearchIndex {
  const imp = doc.analysis.importance; const entries: Entry[] = [];
  const parts = partitionRoots(doc.catalog);
  for (const t of doc.catalog.tables) {
    entries.push({ kind: 'table', id: t.id, label: t.id, detail: t.comment ?? t.kind, lowerLabel: t.id.toLowerCase(), lowerComment: (t.comment ?? '').toLowerCase(), lowerType: '', importance: imp[t.id] ?? 0, partition: parts.has(t.id), short: fuzzysort.prepare(t.id), full: fuzzysort.prepare(t.id) });
  }
  for (const c of doc.catalog.columns) {
    const label = `${c.table}.${c.name}`;
    entries.push({ kind: 'column', id: label, table: c.table, label, detail: `${c.type}${c.comment ? ' — ' + c.comment : ''}`, lowerLabel: label.toLowerCase(), lowerComment: (c.comment ?? '').toLowerCase(), lowerType: c.type.toLowerCase(), importance: imp[c.table] ?? 0, partition: parts.has(c.table), short: fuzzysort.prepare(c.name), full: fuzzysort.prepare(label) });
  }
  for (const t of doc.catalog.types) {
    entries.push({ kind: 'type', id: t.id, label: t.id, detail: t.kind + (t.labels ? ': ' + t.labels.join(', ') : ''), lowerLabel: t.id.toLowerCase(), lowerComment: (t.comment ?? '').toLowerCase(), lowerType: '', importance: 0, partition: false, short: fuzzysort.prepare(t.id), full: fuzzysort.prepare(t.id) });
  }
  return { entries, pool: entries.filter((e) => !e.partition) };
}

const EXACT = 10_000; const TABLE_BONUS = 100; const PREFIX = 50; const COMMENT = -2000;
/**
 * The lowest fuzzysort score (0 to 1) kept for a query of `n` characters. Letters picked out one by one across a long
 * name (`users` in `customer_customer_item_25`) score about 0.3, contiguous or word-initial matches (`cust_id`,
 * `custid`, `core.us`) 0.7 and up. Longer queries need a higher score: a short query has few ways to match, a long one
 * matched letter by letter is almost never what was meant. A typo that leaves the query a scattered subsequence
 * (`rentl`) is dropped with them.
 */
export const fuzzyThreshold = (n: number) => Math.min(0.45, 0.25 + 0.05 * n);

export function search(index: SearchIndex, raw: string, limit = 50): SearchHit[] {
  let q = raw.trim(); if (!q) return [];
  let kinds: ReadonlySet<string> | null = null; let byType = false;
  const m = /^(col|type):/i.exec(q);
  if (m) { byType = m[1]!.toLowerCase() === 'type'; kinds = new Set(['column']); q = q.slice(m[0].length).trim(); }
  if (!q) return [];
  const ql = q.toLowerCase();
  const inKind = (e: Entry) => !kinds || kinds.has(e.kind);
  const scored = new Map<string, { e: Entry; s: number }>();
  const offer = (e: Entry, s: number) => { const prev = scored.get(e.id); if (!prev || s > prev.s) scored.set(e.id, { e, s }); };
  if (byType) {
    for (const e of index.pool) {
      if (!inKind(e)) continue;
      if (e.lowerType === ql) offer(e, EXACT); else if (e.lowerType.startsWith(ql)) offer(e, PREFIX); else if (e.lowerType.includes(ql)) offer(e, 0);
    }
  } else {
    // Exact: full label, or a trailing `.name` segment (`users` -> app.users, `users.email` -> app.users.email), over the full
    // entry list so partitions stay reachable. A partition's column matches only when the query names the partition.
    for (const e of index.entries) {
      if (!inKind(e)) continue;
      if (e.lowerLabel === ql || (e.lowerLabel.endsWith('.' + ql) && !(e.partition && e.kind === 'column' && !ql.includes('.')))) offer(e, EXACT + (e.kind === 'table' ? TABLE_BONUS : 0));
    }
    const pool = kinds ? index.pool.filter(inKind) : index.pool;
    for (const e of pool) if (e.lowerComment.includes(ql)) offer(e, COMMENT);
    for (const r of fuzzysort.go(q, pool, { key: q.includes('.') ? 'full' : 'short', limit: limit * 4, threshold: fuzzyThreshold(q.length) })) offer(r.obj, r.score);
  }
  return [...scored.values()]
    .sort((a, b) => b.s - a.s || b.e.importance - a.e.importance || compareStrings(a.e.label, b.e.label))
    .slice(0, limit)
    .map(({ e, s }) => ({ kind: e.kind, id: e.id, ...(e.table ? { table: e.table } : {}), label: e.label, detail: e.detail, score: s }));
}
