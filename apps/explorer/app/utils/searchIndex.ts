import fuzzysort, { type Prepared } from 'fuzzysort';
import { compareStrings, partitionRoots, type SchemaDocument } from '@flowerd/core/browser';

export interface SearchHit { kind: 'table' | 'column' | 'type'; id: string; table?: string; label: string; detail: string; score: number }
interface Entry {
  kind: SearchHit['kind']; id: string; table?: string; label: string; detail: string;
  lowerLabel: string; lowerComment: string; lowerType: string; importance: number;
  /** Partition relations and their columns: reachable by exact match only, so 55 sibling partitions do not flood results. */
  partition: boolean;
  prepared: Prepared;
}
export interface SearchIndex { entries: Entry[] }

export function buildSearchIndex(doc: SchemaDocument): SearchIndex {
  const imp = doc.analysis.importance; const entries: Entry[] = [];
  const parts = partitionRoots(doc.catalog);
  for (const t of doc.catalog.tables) {
    entries.push({ kind: 'table', id: t.id, label: t.id, detail: t.comment ?? t.kind, lowerLabel: t.id.toLowerCase(), lowerComment: (t.comment ?? '').toLowerCase(), lowerType: '', importance: imp[t.id] ?? 0, partition: parts.has(t.id), prepared: fuzzysort.prepare(t.id) });
  }
  for (const c of doc.catalog.columns) {
    const label = `${c.table}.${c.name}`;
    entries.push({ kind: 'column', id: label, table: c.table, label, detail: `${c.type}${c.comment ? ' — ' + c.comment : ''}`, lowerLabel: label.toLowerCase(), lowerComment: (c.comment ?? '').toLowerCase(), lowerType: c.type.toLowerCase(), importance: imp[c.table] ?? 0, partition: parts.has(c.table), prepared: fuzzysort.prepare(label) });
  }
  for (const t of doc.catalog.types) {
    entries.push({ kind: 'type', id: t.id, label: t.id, detail: t.kind + (t.labels ? ': ' + t.labels.join(', ') : ''), lowerLabel: t.id.toLowerCase(), lowerComment: (t.comment ?? '').toLowerCase(), lowerType: '', importance: 0, partition: false, prepared: fuzzysort.prepare(t.id) });
  }
  return { entries };
}

const EXACT = 10_000; const COMMENT = -2000;

export function search(index: SearchIndex, raw: string, limit = 50): SearchHit[] {
  let q = raw.trim(); if (!q) return [];
  let pool = index.entries; let byType = false;
  if (q.startsWith('col:')) { q = q.slice(4).trim(); pool = pool.filter((e) => e.kind === 'column'); }
  else if (q.startsWith('type:')) { q = q.slice(5).trim(); pool = pool.filter((e) => e.kind === 'column'); byType = true; }
  if (!q) return [];
  const ql = q.toLowerCase();
  const scored = new Map<string, { e: Entry; s: number }>();
  const offer = (e: Entry, s: number) => { const prev = scored.get(e.id); if (!prev || s > prev.s) scored.set(e.id, { e, s }); };
  // Exact: full label, or a trailing `.name` segment match (`users` -> app.users, `users.email` -> app.users.email).
  // A partition's column matches only when the query names the partition (`part.col`), so `col:id` skips every partition.
  const isExact = (e: Entry) => byType ? e.lowerType === ql
    : e.lowerLabel === ql || (e.lowerLabel.endsWith('.' + ql) && !(e.partition && e.kind === 'column' && !ql.includes('.')));
  if (byType) {
    for (const e of pool) { if (e.partition) continue; if (e.lowerType === ql) offer(e, EXACT); else if (e.lowerType.includes(ql)) offer(e, 0); }
  } else {
    for (const e of pool) {
      if (isExact(e)) offer(e, EXACT);
      else if (!e.partition && e.lowerComment.includes(ql)) offer(e, COMMENT);
    }
    for (const r of fuzzysort.go(q, pool, { key: 'prepared', limit: limit * 4, threshold: -5000 })) {
      if (!r.obj.partition) offer(r.obj, r.score);
    }
  }
  return [...scored.values()]
    .sort((a, b) => b.s - a.s || b.e.importance - a.e.importance || compareStrings(a.e.label, b.e.label))
    .slice(0, limit)
    .map(({ e, s }) => ({ kind: e.kind, id: e.id, ...(e.table ? { table: e.table } : {}), label: e.label, detail: e.detail, score: s }));
}
