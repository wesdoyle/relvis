// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument } from '@flowerd/core/browser';
import Rail from '../app/components/Rail.vue';
import { buildMapGraph, applyMapLayout } from '../app/utils/mapLayout';
import { gridLayout } from '../app/utils/layoutClient';
const doc = parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/tiny.json'), 'utf8')));

describe('Rail', () => {
  it('lists clusters with counts and tables with kind glyphs', async () => {
    const w = mount(Rail, { props: { doc, selected: null, focused: 'app.users', collapsed: new Set<string>() } });
    expect(w.text()).toContain('app'); expect(w.text()).toContain('7');
    expect(w.find('[data-table="app.open_tasks"] .kind').text()).toBe('◇');
    expect(w.find('[data-table="app.users"]').classes()).toContain('focused');
    await w.find('[data-table="app.teams"]').trigger('click'); expect(w.emitted('select')?.[0]).toEqual(['app.teams']);
    await w.find('[data-table="app.teams"]').trigger('dblclick'); expect(w.emitted('focus')?.[0]).toEqual(['app.teams']);
  });
  it('collapsed clusters hide their tables', () => {
    const w = mount(Rail, { props: { doc, selected: null, focused: null, collapsed: new Set(['app']) } });
    expect(w.find('[data-table="app.users"]').exists()).toBe(false);
  });
  it('lists a partitioned parent once with a partition-count suffix', () => {
    const base = doc.catalog.tables.find((t) => t.id === 'app.tasks')!;
    const part = (n: number) => ({ ...base, id: `app.tasks_p${n}`, name: `tasks_p${n}`, kind: 'partition' as const, partitionOf: 'app.tasks' });
    const d = structuredClone(doc);
    d.catalog.tables.push(part(1), part(2));
    d.analysis.clusters[0]!.tables.push('app.tasks_p1', 'app.tasks_p2');
    const w = mount(Rail, { props: { doc: d, selected: null, focused: null, collapsed: new Set<string>() } });
    expect(w.find('[data-table="app.tasks_p1"]').exists()).toBe(false);
    expect(w.find('[data-table="app.tasks"]').text()).toContain('▤ 2');
  });
  it('two-level partitioning: the root row counts every descendant partition, like the map tile', () => {
    const base = doc.catalog.tables.find((t) => t.id === 'app.tasks')!;
    const rel = (id: string, kind: 'partitioned' | 'partition', partitionOf: string) => ({ ...base, id, name: id.slice(4), kind, partitionOf });
    const d = structuredClone(doc);
    d.catalog.tables.find((t) => t.id === 'app.tasks')!.kind = 'partitioned';
    const extra = [rel('app.tasks_2025', 'partitioned', 'app.tasks'), rel('app.tasks_2025_q1', 'partition', 'app.tasks_2025'), rel('app.tasks_2025_q2', 'partition', 'app.tasks_2025')];
    d.catalog.tables.push(...extra);
    d.analysis.clusters[0]!.tables.push(...extra.map((t) => t.id));
    const w = mount(Rail, { props: { doc: d, selected: null, focused: null, collapsed: new Set<string>() } });
    for (const t of extra) expect(w.find(`[data-table="${t.id}"]`).exists()).toBe(false);
    expect(w.find('[data-table="app.tasks"]').text()).toContain('▤ 3');
    const { graph, tiles } = buildMapGraph(d);
    expect(applyMapLayout(gridLayout(graph), tiles, d).clusters.flatMap((c) => c.tiles).find((t) => t.id === 'app.tasks')!.partitions).toBe(3);
  });
  it('rows are buttons: Shift+Enter focuses, selected row has aria-current', async () => {
    const w = mount(Rail, { props: { doc, selected: 'app.teams', focused: null, collapsed: new Set<string>() } });
    const row = w.find('[data-table="app.teams"]');
    expect(row.element.tagName).toBe('BUTTON');
    expect(row.attributes('aria-current')).toBe('true');
    expect(w.find('[data-table="app.users"]').attributes('aria-current')).toBeUndefined();
    await row.trigger('keydown', { key: 'Enter', shiftKey: true });
    expect(w.emitted('focus')?.[0]).toEqual(['app.teams']);
    expect(w.emitted('select')).toBeUndefined();
  });
  it('is a single tab stop (the selected row, else the first control); Up/Down move focus inside without reaching window keys', async () => {
    const w = mount(Rail, { props: { doc, selected: 'app.teams', focused: null, collapsed: new Set<string>() }, attachTo: document.body });
    const stops = () => w.findAll('button').filter((b) => b.attributes('tabindex') === '0');
    expect(stops().map((b) => b.attributes('data-table'))).toEqual(['app.teams']);
    const seen: string[] = []; const spy = (e: KeyboardEvent) => seen.push(e.key);
    window.addEventListener('keydown', spy);
    try {
      const row = w.find('[data-table="app.teams"]');
      (row.element as HTMLElement).focus();
      await row.trigger('keydown', { key: 'ArrowDown' });
      const next = document.activeElement as HTMLElement;
      expect(next).not.toBe(row.element); expect(next.tagName).toBe('BUTTON');
      await w.vm.$nextTick();
      expect(next.getAttribute('tabindex')).toBe('0'); expect(stops()).toHaveLength(1);
      await w.find('[data-table="app.teams"]').trigger('keydown', { key: 'ArrowUp' });
      expect(seen).toEqual([]);
    } finally { window.removeEventListener('keydown', spy); w.unmount(); }
    const none = mount(Rail, { props: { doc, selected: null, focused: null, collapsed: new Set<string>() } });
    expect(none.findAll('button').filter((b) => b.attributes('tabindex') === '0')).toHaveLength(1);
    expect(none.findAll('button')[0]!.attributes('tabindex')).toBe('0');
  });
});

describe('Rail cluster rename', () => {
  it('shows the custom name, and double-click edits it inline and emits rename', async () => {
    const cluster = doc.analysis.clusters[0]!;
    const w = mount(Rail, { props: { doc, selected: null, focused: null, collapsed: new Set<string>(), clusterNames: { [cluster.id]: 'Renamed' } }, attachTo: document.body });
    const btn = w.find(`[data-key="name:${cluster.id}"]`);
    expect(btn.text()).toContain('Renamed');
    await btn.trigger('dblclick');
    const input = w.find('input.rename'); expect((input.element as HTMLInputElement).value).toBe('Renamed');
    await input.setValue('Mine'); await input.trigger('keydown', { key: 'Enter' });
    expect(w.emitted('rename')?.[0]).toEqual([cluster.id, 'Mine']); expect(w.find('input.rename').exists()).toBe(false);
    w.unmount();
  });
  it('Escape cancels without emitting', async () => {
    const cluster = doc.analysis.clusters[0]!;
    const w = mount(Rail, { props: { doc, selected: null, focused: null, collapsed: new Set<string>() }, attachTo: document.body });
    await w.find(`[data-key="name:${cluster.id}"]`).trigger('dblclick');
    const input = w.find('input.rename'); await input.setValue('X'); await input.trigger('keydown', { key: 'Escape' });
    expect(w.emitted('rename')).toBeUndefined(); expect(w.find('input.rename').exists()).toBe(false);
    w.unmount();
  });
});
