// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { computed, nextTick, ref } from 'vue';
import { parseDocument } from '@flowerd/core/browser';
import { gridLayout } from '../app/utils/layoutClient';
import { DEFAULT_VIEW, type ViewState } from '../app/utils/viewState';
import type { LayoutRequest, LayoutResult } from '../app/utils/layoutTypes';

const view = ref<ViewState>({ ...DEFAULT_VIEW, view: 'focus', t: 'app.users', sel: 'app.users' });
vi.mock('../app/composables/useViewState', () => ({
  useViewState: () => ({ state: computed(() => view.value), update: (p: Partial<ViewState>) => { view.value = { ...view.value, ...p }; }, focus: () => {}, notices: computed(() => []), toMap: () => {} }),
}));
vi.mock('../app/composables/useLayoutClient', () => ({
  useLayoutClient: () => ({ layout: async (req: LayoutRequest): Promise<LayoutResult> => ({ id: req.id, graph: gridLayout(req.graph), ms: 1, fallback: false }) }),
}));
const { default: FocusView } = await import('../app/components/FocusView.vue');

const doc = parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/tiny.json'), 'utf8')));
const flush = async () => { for (let i = 0; i < 6; i++) { await Promise.resolve(); await nextTick(); } };

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 4000, bottom: 3000, width: 4000, height: 3000, toJSON() {} }) as DOMRect;
});
let w: VueWrapper | null = null;
afterEach(() => { w?.unmount(); w = null; });

describe('FocusView', () => {
  it('draws a selected column as a highlighted row and a selected relationship as an accent edge', async () => {
    view.value = { ...DEFAULT_VIEW, view: 'focus', t: 'app.users', sel: 'app.teams.owner_id' };
    w = mount(FocusView, { props: { doc, hidden: new Set<string>(), unfolded: new Set<string>() }, attachTo: document.body });
    await flush(); await new Promise((r) => setTimeout(r, 300)); await flush();
    expect(w.find('[data-table="app.teams"] [data-column="owner_id"]').classes()).toContain('sel');
    expect(w.findAll('.column.sel')).toHaveLength(1);
    expect(w.findAll('.edge.selected')).toHaveLength(0);
    view.value = { ...view.value, sel: 'rel:app.teams.teams_owner_fk' };
    await flush();
    expect(w.findAll('.edge.selected').map((e) => e.attributes('data-edge'))).toEqual(['app.teams.teams_owner_fk']);
    expect(w.findAll('.column.sel')).toHaveLength(0);
    view.value = { ...DEFAULT_VIEW, view: 'focus', t: 'app.users', sel: 'app.users' };
  });
  it('opens on the focus table and its direct neighbours when they fit at 60% or more', async () => {
    const orig = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 1100, bottom: 700, width: 1100, height: 700, toJSON() {} }) as DOMRect;
    try {
      view.value = { ...DEFAULT_VIEW, view: 'focus', t: 'app.users', sel: 'app.users', d: 2 };
      w = mount(FocusView, { props: { doc, hidden: new Set<string>(), unfolded: new Set<string>() }, attachTo: document.body });
      await flush(); await new Promise((r) => setTimeout(r, 400)); await flush();
      const k = Number(/scale\(([\d.e-]+)\)/.exec(w.find('svg > g').attributes('transform') ?? '')![1]);
      expect(k).toBeGreaterThanOrEqual(0.6); expect(k).toBeLessThanOrEqual(1);
      const vm = w.vm as unknown as { visibleRect: { x: number; y: number; width: number; height: number }; navScene: { nodes: Array<{ id: string; x: number; y: number; width: number; height: number }> } };
      const v = vm.visibleRect;
      const neighbours = ['app.users', 'app.memberships', 'app.profiles', 'app.tasks', 'app.teams'];
      for (const n of vm.navScene.nodes.filter((x) => neighbours.includes(x.id))) {
        expect(n.x >= v.x - 1 && n.y >= v.y - 1 && n.x + n.width <= v.x + v.width + 1 && n.y + n.height <= v.y + v.height + 1, n.id).toBe(true);
      }
    } finally { HTMLElement.prototype.getBoundingClientRect = orig; view.value = { ...DEFAULT_VIEW, view: 'focus', t: 'app.users', sel: 'app.users' }; }
  }, 30_000);
  it('opens on the focus table at the opening scale (85%) when its neighbours do not fit at 60%; fitting shows the whole scene', async () => {
    const orig = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 420, bottom: 320, width: 420, height: 320, toJSON() {} }) as DOMRect;
    try {
      view.value = { ...DEFAULT_VIEW, view: 'focus', t: 'app.users', sel: 'app.users', d: 2 };
      w = mount(FocusView, { props: { doc, hidden: new Set<string>(), unfolded: new Set<string>() }, attachTo: document.body });
      await flush(); await new Promise((r) => setTimeout(r, 400)); await flush();
      const scale = () => Number(/scale\(([\d.e-]+)\)/.exec(w!.find('svg > g').attributes('transform') ?? '')![1]);
      expect(scale()).toBeCloseTo(0.85, 3);
      const vm = w.vm as unknown as { fit: () => void; visibleRect: { x: number; y: number; width: number; height: number } };
      vm.fit(); await new Promise((r) => setTimeout(r, 400)); await flush();
      expect(scale()).toBeLessThan(0.85);
    } finally { HTMLElement.prototype.getBoundingClientRect = orig; view.value = { ...DEFAULT_VIEW, view: 'focus', t: 'app.users', sel: 'app.users' }; }
  }, 30_000);
  it('hovering an edge shows a tooltip with the constraint name, columns, cardinality and actions', async () => {
    w = mount(FocusView, { props: { doc, hidden: new Set<string>(), unfolded: new Set<string>() }, attachTo: document.body });
    await flush(); await new Promise((r) => setTimeout(r, 300)); await flush();
    expect(w.find('[data-edge-tooltip]').exists()).toBe(false);
    const edge = w.find('[data-edge="app.teams.teams_owner_fk"]');
    await edge.trigger('pointerenter');
    const tip = w.find('[data-edge-tooltip]');
    expect(tip.text()).toContain('teams_owner_fk');
    expect(tip.text()).toMatch(/teams\.owner_id → users\.id/);
    expect(tip.text()).toMatch(/many-to-one, (optional|mandatory)/);
    expect(tip.text()).toContain('ON DELETE');
    await edge.trigger('pointerleave');
    expect(w.find('[data-edge-tooltip]').exists()).toBe(false);
  });
  it('animates between layouts that share tables (depth change), not on first show, and not with reduced motion', async () => {
    view.value = { ...DEFAULT_VIEW, view: 'focus', t: 'app.teams', sel: 'app.teams', d: 1 };
    w = mount(FocusView, { props: { doc, hidden: new Set<string>(), unfolded: new Set<string>() }, attachTo: document.body });
    await flush(); await new Promise((r) => setTimeout(r, 300)); await flush();
    expect(w.find('.focus-scene').classes()).not.toContain('animate');
    const before = new Set(w.findAll('[data-table]').map((t) => t.attributes('data-table')));
    view.value = { ...view.value, d: 2 };
    await flush(); await new Promise((r) => setTimeout(r, 50)); await flush();
    expect(w.find('.focus-scene').classes()).toContain('animate');
    const entering = w.findAll('[data-table].entering').map((t) => t.attributes('data-table'));
    expect(entering.length).toBeGreaterThan(0);
    for (const id of entering) expect(before.has(id)).toBe(false);
    expect(w.find(`[data-table="app.teams"]`).classes()).not.toContain('entering');
    await new Promise((r) => setTimeout(r, 600)); await flush();
    expect(w.find('.focus-scene').classes()).not.toContain('animate');

    const mm = window.matchMedia; window.matchMedia = ((q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    try {
      view.value = { ...view.value, d: 1 };
      await flush(); await new Promise((r) => setTimeout(r, 50)); await flush();
      expect(w.find('.focus-scene').classes()).not.toContain('animate');
    } finally { window.matchMedia = mm; view.value = { ...DEFAULT_VIEW, view: 'focus', t: 'app.users', sel: 'app.users' }; }
  });
  it('exposes status counts for the drawn scene, with hidden neighbours counted', async () => {
    w = mount(FocusView, { props: { doc, hidden: new Set(['app.teams']), unfolded: new Set<string>() }, attachTo: document.body });
    await flush(); await new Promise((r) => setTimeout(r, 300)); await flush();
    const vm = w.vm as unknown as { counts: { tables: number; edges: number; hidden: number }; navScene: { nodes: unknown[] } };
    expect(vm.counts.tables).toBe(vm.navScene.nodes.length);
    expect(vm.counts.edges).toBe(w.findAll('.edge.fk, .edge.junction').length);
    expect(vm.counts.hidden).toBe(1);
  });
  it('hovering a table highlights its edges and dims the tables and edges it does not touch', async () => {
    w = mount(FocusView, { props: { doc, hidden: new Set<string>(), unfolded: new Set<string>() }, attachTo: document.body });
    await flush(); await new Promise((r) => setTimeout(r, 300)); await flush();
    const teams = w.find('[data-table="app.teams"]');
    expect(teams.exists()).toBe(true);
    expect(w.findAll('.edge.highlighted')).toHaveLength(0); expect(w.findAll('.table.dimmed')).toHaveLength(0);
    await teams.trigger('pointerenter');
    const lit = w.findAll('.edge.highlighted').map((e) => e.attributes('data-edge'));
    expect(lit.sort()).toEqual(['app.memberships.memberships_team_fk', 'app.teams.teams_created_by_fk', 'app.teams.teams_owner_fk']);
    expect(w.find('[data-table="app.users"]').classes()).not.toContain('dimmed'); // linked by teams' FKs
    expect(w.find('[data-table="app.profiles"]').classes()).toContain('dimmed');
    expect(w.findAll('.edge.dimmed').length).toBeGreaterThan(0);
    await teams.trigger('pointerleave');
    expect(w.findAll('.edge.highlighted')).toHaveLength(0); expect(w.findAll('.table.dimmed')).toHaveLength(0);
  });
  it('dims the tables in dimmedTables (hidden tables shown with H)', async () => {
    w = mount(FocusView, { props: { doc, hidden: new Set<string>(), unfolded: new Set<string>(), dimmedTables: new Set(['app.teams']) }, attachTo: document.body });
    await flush(); await new Promise((r) => setTimeout(r, 300)); await flush();
    expect(w.find('[data-table="app.teams"]').classes()).toContain('dimmed');
    expect(w.find('[data-table="app.users"]').classes()).not.toContain('dimmed');
  });
  it('exposes the scene for keyboard navigation, and shows the minimap only while part of the scene is out of view', async () => {
    w = mount(FocusView, { props: { doc, hidden: new Set<string>(), unfolded: new Set<string>() }, attachTo: document.body });
    await flush(); await new Promise((r) => setTimeout(r, 300)); await flush();
    const vm = w.vm as unknown as { navScene: { nodes: Array<{ id: string }> } | null; centerOn: (x: number, y: number, animate?: boolean) => void; fit: () => void };
    expect(vm.navScene!.nodes.map((n) => n.id)).toContain('app.users');
    expect(w.find('[data-minimap]').exists()).toBe(false); // 4000×3000 viewport: everything fits
    vm.centerOn(20000, 20000, false); await flush();
    expect(w.find('[data-minimap]').exists()).toBe(true);
    vm.fit(); await new Promise((r) => setTimeout(r, 300)); await flush();
    expect(w.find('[data-minimap]').exists()).toBe(false);
  });
  it('tables are focusable with one tab stop: the selected table, else the focus table', async () => {
    view.value = { ...view.value, sel: 'app.teams' };
    w = mount(FocusView, { props: { doc, hidden: new Set<string>(), unfolded: new Set<string>() }, attachTo: document.body });
    await flush(); await new Promise((r) => setTimeout(r, 300)); await flush();
    const stops = () => w!.findAll('.table').filter((t) => t.attributes('tabindex') === '0').map((t) => t.attributes('data-table'));
    expect(stops()).toEqual(['app.teams']);
    expect(w.find('[data-table="app.teams"]').attributes('role')).toBe('button');
    view.value = { ...view.value, sel: 'app.teams.name' }; await flush();
    expect(stops()).toEqual(['app.users']);
    view.value = { ...view.value, sel: 'app.users' };
  });
  it('cleanup lens: ghost box, evidence subtitle and unused-index mark, with the same geometry as the structure lens', async () => {
    const raw = JSON.parse(JSON.stringify(doc)) as typeof doc;
    const ev = ['No reads in 212 days (counters since 2026-03-18).', 'Second line.'];
    raw.analysis.findings = [
      { id: 'unused-table:app.teams', rule: 'unused-table', category: 'cleanup', subject: { kind: 'table', id: 'app.teams', table: 'app.teams' }, severity: 'high', confidence: 'high', summary: 's', evidence: ev },
      { id: 'unused-index:app.users.users_email_key', rule: 'unused-index', category: 'cleanup', subject: { kind: 'index', id: 'app.users.users_email_key', table: 'app.users' }, severity: 'high', confidence: 'medium', summary: 's', evidence: ['Index never scanned.'] },
    ] as typeof doc.analysis.findings;
    const cdoc = parseDocument(raw);
    view.value = { ...DEFAULT_VIEW, view: 'focus', t: 'app.users', sel: 'app.users' };
    const props = { doc: cdoc, hidden: new Set<string>(), unfolded: new Set<string>() };
    const snap = (x: VueWrapper) => x.findAll('[data-table]').map((t) => [t.attributes('data-table'), t.attributes('style'), t.find('rect.body').attributes('width'), t.find('rect.body').attributes('height')]);
    w = mount(FocusView, { props: { ...props, lens: 'structure' }, attachTo: document.body });
    await flush(); await new Promise((r) => setTimeout(r, 300)); await flush();
    const structure = snap(w);
    expect(w.findAll('.ghost')).toHaveLength(0); expect(w.findAll('[data-subtitle]')).toHaveLength(0); expect(w.findAll('[data-mark]')).toHaveLength(0);
    await w.setProps({ lens: 'cleanup' }); await flush();
    const teams = w.find('[data-table="app.teams"]');
    expect(teams.classes()).toContain('ghost');
    expect(teams.find('[data-subtitle]').text()).toContain('no reads');
    expect(w.find('[data-table="app.users"]').classes()).not.toContain('ghost');
    expect(w.find('[data-table="app.users"] [data-column="email"] [data-mark="unused-index"]').exists()).toBe(true);
    expect(w.find('[data-table="app.users"] [data-subtitle]').text()).toContain('1 unused index');
    expect(snap(w)).toEqual(structure);
    await w.setProps({ dismissed: new Set(['unused-table:app.teams', 'unused-index:app.users.users_email_key']) }); await flush();
    expect(w.findAll('.ghost')).toHaveLength(0); expect(w.findAll('[data-subtitle]')).toHaveLength(0); expect(w.findAll('[data-mark]')).toHaveLength(0);
  });
  it('unused-index marks resolve the leading column from the catalog and skip expression indexes', async () => {
    const raw = JSON.parse(JSON.stringify(doc)) as typeof doc;
    raw.catalog.indexes.find((i) => i.id === 'app.users.users_email_key')!.expressions = true;
    raw.analysis.findings = [{ id: 'ui', rule: 'unused-index', category: 'cleanup', subject: { kind: 'index', id: 'app.users.users_email_key', table: 'app.users' }, severity: 'high', confidence: 'medium', summary: 's', evidence: ['e'] }] as typeof doc.analysis.findings;
    view.value = { ...DEFAULT_VIEW, view: 'focus', t: 'app.users', sel: 'app.users' };
    w = mount(FocusView, { props: { doc: parseDocument(raw), hidden: new Set<string>(), unfolded: new Set<string>(), lens: 'cleanup' }, attachTo: document.body });
    await flush(); await new Promise((r) => setTimeout(r, 300)); await flush();
    expect(w.findAll('[data-mark]')).toHaveLength(0);
  });
  it('pagila: every unused-index finding marks its leading column, including indexes of partitions drawn as their root', async () => {
    const pagila = parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/pagila.json'), 'utf8')));
    const unused = pagila.analysis.findings.filter((f) => f.rule === 'unused-index');
    expect(unused).toHaveLength(5);
    const lead = (id: string) => pagila.catalog.indexes.find((i) => i.id === id)!.columns[0]!;
    for (const table of ['public.payment', 'public.film']) {
      view.value = { ...DEFAULT_VIEW, view: 'focus', t: table, sel: table };
      w = mount(FocusView, { props: { doc: pagila, hidden: new Set<string>(), unfolded: new Set<string>(), lens: 'cleanup' }, attachTo: document.body });
      await flush(); await new Promise((r) => setTimeout(r, 400)); await flush();
      const expected = new Set(unused.filter((f) => f.subject.table === table).map((f) => lead(f.subject.id)));
      const marked = new Set(w.findAll(`[data-table="${table}"] [data-mark="unused-index"]`).map((m) => m.element.closest('[data-column]')!.getAttribute('data-column')));
      expect(expected.size).toBeGreaterThan(0);
      for (const c of expected) expect(marked.has(c), `${table}.${c}`).toBe(true);
      w.unmount(); w = null;
    }
  });
  it('an unused index led by a column folded out of the box is marked on the fold row', async () => {
    const raw = JSON.parse(JSON.stringify(doc)) as typeof doc;
    const proto = raw.catalog.columns.find((c) => c.table === 'app.users')!;
    for (let k = 0; k < 24; k++) raw.catalog.columns.push({ ...proto, name: `extra_${k}`, ordinal: 100 + k });
    raw.catalog.indexes.push({ ...raw.catalog.indexes.find((i) => i.id === 'app.users.users_email_key')!, id: 'app.users.ix_extra', name: 'ix_extra', columns: ['extra_23'] });
    raw.analysis.findings = [{ id: 'ui', rule: 'unused-index', category: 'cleanup', subject: { kind: 'index', id: 'app.users.ix_extra', table: 'app.users' }, severity: 'high', confidence: 'medium', summary: 's', evidence: ['e'] }] as typeof doc.analysis.findings;
    view.value = { ...DEFAULT_VIEW, view: 'focus', t: 'app.users', sel: 'app.users' };
    w = mount(FocusView, { props: { doc: parseDocument(raw), hidden: new Set<string>(), unfolded: new Set<string>(), lens: 'cleanup' }, attachTo: document.body });
    await flush(); await new Promise((r) => setTimeout(r, 400)); await flush();
    const mark = w.find('[data-table="app.users"] [data-fold] [data-mark]');
    expect(mark.exists()).toBe(true); expect(mark.find('title').text()).toContain('ix_extra');
    expect(w.findAll('[data-table="app.users"] .column [data-mark]')).toHaveLength(0);
  });
});
