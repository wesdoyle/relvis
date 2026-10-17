import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument } from '@verdant/core/browser';
import { buildSearchIndex, search } from '../app/utils/searchIndex';
const load = (name: string) => parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures', name), 'utf8')));
const tiny = load('tiny.json');
const big = load('synthetic-500.json');

describe('search', () => {
  const idx = buildSearchIndex(tiny);
  it('ranks an exact table name first', () => { expect(search(idx, 'users')[0]).toMatchObject({ kind: 'table', id: 'app.users' }); });
  it('matches comments', () => { expect(search(idx, 'log in')[0]?.id).toBe('app.users'); });
  it('col: restricts to columns and table.column matches exactly', () => {
    expect(search(idx, 'col:email')[0]).toMatchObject({ kind: 'column', id: 'app.users.email' });
    expect(search(idx, 'col:email').every((h) => h.kind === 'column')).toBe(true);
    expect(search(idx, 'users.email')[0]?.id).toBe('app.users.email');
  });
  it('type: searches column types', () => { expect(search(idx, 'type:numeric').every((h) => h.kind === 'column')).toBe(true); expect(search(idx, 'type:numeric')[0]?.id).toBe('app.projects.budget'); });
  it('returns nothing for empty queries and bare prefixes', () => { for (const q of ['', '  ', 'col:', 'type:']) expect(search(idx, q)).toEqual([]); });
  it('keeps partitions out of fuzzy results but reachable by exact name', () => {
    const d = structuredClone(tiny);
    const base = d.catalog.tables.find((t) => t.id === 'app.tasks')!;
    for (let n = 1; n <= 3; n++) {
      d.catalog.tables.push({ ...base, id: `app.tasks_p${n}`, name: `tasks_p${n}`, kind: 'partition', partitionOf: 'app.tasks' });
      for (const c of d.catalog.columns.filter((c) => c.table === 'app.tasks')) d.catalog.columns.push({ ...c, table: `app.tasks_p${n}` });
    }
    const pidx = buildSearchIndex(d);
    const ids = search(pidx, 'tasks').map((h) => h.id);
    expect(ids[0]).toBe('app.tasks');
    expect(ids.some((i) => i.startsWith('app.tasks_p'))).toBe(false);
    expect(search(pidx, 'col:title').some((h) => h.table?.startsWith('app.tasks_p'))).toBe(false);
    expect(search(pidx, 'tasks_p2')[0]?.id).toBe('app.tasks_p2');
    expect(search(pidx, 'tasks_p2.title')[0]?.id).toBe('app.tasks_p2.title');
  });
  it('does not let partitions push real hits out of the fuzzy window', () => {
    const d = structuredClone(tiny);
    const base = d.catalog.tables.find((t) => t.id === 'app.tasks')!;
    const real = { ...base, id: 'app.tasks_archive', name: 'tasks_archive', kind: 'table' as const, partitionOf: null };
    d.catalog.tables.push(real);
    const col = (table: string, name: string) => ({ ...d.catalog.columns[0]!, table, name });
    for (let c = 0; c < 5; c++) d.catalog.columns.push(col('app.tasks_archive', `tasks_col${c}`));
    for (let n = 0; n < 60; n++) {
      const id = `app.tasks_p${String(n).padStart(2, '0')}`;
      d.catalog.tables.push({ ...base, id, name: id.slice(4), kind: 'partition', partitionOf: 'app.tasks' });
      for (let c = 0; c < 5; c++) d.catalog.columns.push(col(id, `tasks_col${c}`));
    }
    const pidx = buildSearchIndex(d);
    expect(search(pidx, 'tasks', 10).map((h) => h.id)).toContain('app.tasks_archive');
    const cols = search(pidx, 'col:tasks_col', 10);
    expect(cols.length).toBe(5); expect(cols.every((h) => h.table === 'app.tasks_archive')).toBe(true);
  });
  it('ranks the table first and does not drown it in its own columns', () => {
    const hits = search(idx, 'users');
    expect(hits[0]?.id).toBe('app.users');
    expect(hits.slice(0, 5).filter((h) => h.kind === 'column').length).toBeLessThanOrEqual(2);
  });
  it('prefers a table over a same-named column on exact match', () => {
    const d = structuredClone(tiny);
    d.catalog.columns.push({ ...d.catalog.columns[0]!, table: 'app.teams', name: 'users' });
    const hits = search(buildSearchIndex(d), 'users');
    expect(hits[0]?.id).toBe('app.users');
  });
  it('accepts upper-case prefixes and ranks type prefix matches above substrings', () => {
    expect(search(idx, 'COL:email')[0]?.id).toBe('app.users.email');
    const d = structuredClone(tiny);
    d.catalog.columns.push({ ...d.catalog.columns[0]!, table: 'app.teams', name: 'a1', type: 'xnumeric' }, { ...d.catalog.columns[0]!, table: 'app.teams', name: 'a2', type: 'numeric(9,2)' });
    const ids = search(buildSearchIndex(d), 'TYPE:numeric').map((h) => h.id);
    expect(ids.indexOf('app.teams.a2')).toBeLessThan(ids.indexOf('app.teams.a1'));
  });
  it('caps results and stays fast on the big fixture (Review Focus 1)', () => {
    const bidx = buildSearchIndex(big);
    search(bidx, 'id');
    const t0 = performance.now(); const hits = search(bidx, 'id'); const ms = performance.now() - t0;
    expect(hits.length).toBe(50); expect(ms).toBeLessThan(150);
  });
  it('ranks in tiers: exact, prefix, word-boundary, substring, then fuzzy, dropping nothing', () => {
    const d = structuredClone(big);
    d.catalog.columns.push({ ...d.catalog.columns.find((c) => c.table === 'core.tenants')!, name: 'user_id' });
    const bidx = buildSearchIndex(d);
    const ids = search(bidx, 'users', 200).map((h) => h.id);
    expect(ids[0]).toBe('core.users');
    const userId = ids.indexOf('core.tenants.user_id'); const scattered = ids.findIndex((i) => i.includes('customer_customer_item_25'));
    expect(userId).toBeGreaterThan(0);
    expect(scattered).toBeGreaterThan(userId); // still returned, below every real match
    expect(search(bidx, 'custid')[0]?.id).toMatch(/\.customer_id$/);
    expect(search(bidx, 'core.us')[0]?.id).toBe('core.users');
    // Word-boundary beats a plain substring: `note` after `_` ranks above `note` inside a word.
    const w = structuredClone(tiny);
    w.catalog.columns.push({ ...w.catalog.columns[0]!, table: 'app.teams', name: 'footnote' }, { ...w.catalog.columns[0]!, table: 'app.teams', name: 'team_note' });
    const nids = search(buildSearchIndex(w), 'note').map((h) => h.id);
    expect(nids.indexOf('app.teams.team_note')).toBeLessThan(nids.indexOf('app.teams.footnote'));
  });
  it('a typo that leaves the query a subsequence still finds the table: `rentl` returns rental', () => {
    const p = buildSearchIndex(load('pagila.json'));
    expect(search(p, 'rentl').map((h) => h.id)).toContain('public.rental');
  });
});
