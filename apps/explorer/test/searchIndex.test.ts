import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument } from '@flowerd/core/browser';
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
  it('caps results and stays fast on the big fixture (Review Focus 1)', () => {
    const bidx = buildSearchIndex(big);
    search(bidx, 'id');
    const t0 = performance.now(); const hits = search(bidx, 'id'); const ms = performance.now() - t0;
    console.log(`search("id") on synthetic-500: ${ms.toFixed(1)} ms`);
    expect(hits.length).toBe(50); expect(ms).toBeLessThan(150);
  });
});
