// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { computed, nextTick, ref } from 'vue';
import { parseDocument, type SchemaDocument } from '@flowerd/core/browser';
import { gridLayout } from '../app/utils/layoutClient';
import { DEFAULT_VIEW, type ViewState } from '../app/utils/viewState';
import type { LayoutRequest, LayoutResult } from '../app/utils/layoutTypes';
import { nextInDirection, type NavNode } from '../app/utils/spatialNav';
import { clusterBand } from '../app/utils/cleanupLens';

const view = ref<ViewState>({ ...DEFAULT_VIEW });
const focused: string[] = [];
const layoutCalls: LayoutRequest[] = [];
vi.mock('../app/composables/useViewState', () => ({
  useViewState: () => ({ state: computed(() => view.value), update: (p: Partial<ViewState>) => { view.value = { ...view.value, ...p }; }, focus: (id: string) => { focused.push(id); }, notices: computed(() => []), toMap: () => {} }),
}));
vi.mock('../app/composables/useLayoutClient', () => ({
  useLayoutClient: () => ({ layout: async (req: LayoutRequest): Promise<LayoutResult> => { layoutCalls.push(req); return { id: req.id, graph: gridLayout(req.graph), ms: 1, fallback: false }; } }),
}));
const { default: MapView, resetMapCache } = await import('../app/components/MapView.vue');

const load = (f: string) => parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), `../../packages/core/fixtures/${f}`), 'utf8')));
const synthetic = load('synthetic-500.json');
const flush = async () => { for (let i = 0; i < 6; i++) { await Promise.resolve(); await nextTick(); } };

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800, toJSON() {} }) as DOMRect;
});
let w: VueWrapper | null = null;
beforeEach(() => { sessionStorage.clear(); resetMapCache(); layoutCalls.length = 0; focused.length = 0; view.value = { ...DEFAULT_VIEW }; });
afterEach(() => { w?.unmount(); w = null; });
const transform = () => w!.find('svg > g').attributes('transform');
const mountMap = async (doc: SchemaDocument, extra: Record<string, unknown> = {}) => { w = mount(MapView, { props: { doc, ...extra }, attachTo: document.body }); await flush(); await new Promise((r) => setTimeout(r, 300)); await flush(); };

describe('MapView', () => {
  it('zoomed out, every drawn cluster has an overview label', async () => {
    await mountMap(synthetic);
    expect(w!.find('svg > g').attributes('data-lod')).toBe('names');
    const clusters = w!.findAll('[data-cluster]').map((c) => c.attributes('data-cluster'));
    const labelled = w!.findAll('[data-overview-label]').map((t) => t.attributes('data-overview-label'));
    expect(clusters.length).toBeGreaterThan(10);
    expect(labelled.sort()).toEqual(clusters.sort());
    for (const t of w!.findAll('[data-overview-label]')) expect(t.text().length).toBeGreaterThan(0);
  });
  it('below the names band (no tile text), the overview labels are still drawn: the map is readable on open', async () => {
    const orig = HTMLElement.prototype.getBoundingClientRect;
    // A stage this small fits the 500-table map below 15% zoom.
    HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300, toJSON() {} }) as DOMRect;
    try {
      await mountMap(synthetic);
      expect(w!.find('svg > g').attributes('data-lod')).toBe('blocks');
      const clusters = w!.findAll('[data-cluster]').map((c) => c.attributes('data-cluster'));
      const labelled = w!.findAll('[data-overview-label]').map((t) => t.attributes('data-overview-label'));
      expect(labelled.sort()).toEqual(clusters.sort());
      expect(w!.findAll('[data-cluster] text')).toHaveLength(0); // no tile or header text
    } finally { HTMLElement.prototype.getBoundingClientRect = orig; }
  });
  it('tableRect gives a tile\'s world rectangle in any cluster, also while another cluster is framed; null for hidden tables', async () => {
    const [a, b] = [synthetic.analysis.clusters[0]!, synthetic.analysis.clusters.at(-1)!];
    view.value = { ...DEFAULT_VIEW, c: a.id };
    await mountMap(synthetic, { hidden: new Set([b.tables[1]!]) });
    const vm = w!.vm as unknown as { tableRect: (id: string) => { width: number } | null; navScene: { nodes: Array<{ id: string }> } };
    expect(vm.navScene.nodes.some((n) => n.id === b.tables[0])).toBe(false);
    expect(vm.tableRect(b.tables[0]!)?.width).toBeGreaterThan(0);
    expect(vm.tableRect(b.tables[1]!)).toBeNull();
    expect(vm.tableRect('nope.nope')).toBeNull();
  }, 30_000);
  it('a reload reuses the scene kept in sessionStorage without laying out again', async () => {
    await mountMap(synthetic);
    expect(layoutCalls.length).toBeGreaterThan(0);
    const tiles = w!.findAll('[data-cluster]').length;
    w!.unmount(); w = null; resetMapCache(); layoutCalls.length = 0; // a reload: module cache gone, session storage kept
    await mountMap(synthetic);
    expect(layoutCalls).toHaveLength(0);
    expect(w!.findAll('[data-cluster]').length).toBe(tiles);
  });
  it('clicking a cluster header frames that cluster', async () => {
    await mountMap(synthetic);
    const whole = transform();
    const id = synthetic.analysis.clusters[3]!.id;
    await w!.find(`[data-cluster="${id}"] [data-cluster-header]`).trigger('click');
    expect(view.value.c).toBe(id);
    await new Promise((r) => setTimeout(r, 400)); await flush(); // framing animates over 250ms
    expect(transform()).not.toBe(whole);
    expect(w!.find(`[data-cluster="${id}"]`).classes()).toContain('framed');
  });
  it('a remount with the cached scene restores the last transform instead of re-framing', async () => {
    await mountMap(synthetic);
    const svg = w!.find('.canvas');
    svg.element.dispatchEvent(new WheelEvent('wheel', { deltaX: 120, deltaY: 40, bubbles: true, cancelable: true }));
    await flush();
    const panned = transform();
    w!.unmount(); w = null;
    await mountMap(synthetic);
    expect(layoutCalls.length).toBe(2); // stress + overlap passes, once: the second mount reused the cache
    expect(transform()).toBe(panned);
  });
  it('a document without a fingerprint is cached per document object', async () => {
    const d = structuredClone(synthetic); d.catalog.database.fingerprint = undefined as unknown as string;
    await mountMap(d); w!.unmount(); w = null;
    await mountMap(d);
    expect(layoutCalls.length).toBe(2);
    w!.unmount(); w = null;
    await mountMap(structuredClone(d));
    expect(layoutCalls.length).toBe(4);
  });
  it('an empty database shows the empty-state notice', async () => {
    const d = structuredClone(load('tiny.json'));
    d.catalog.tables = []; d.catalog.columns = []; d.analysis.clusters = []; d.analysis.clusterEdges = []; d.catalog.database.fingerprint = 'empty';
    await mountMap(d);
    expect(w!.find('[data-notice="empty"]').text()).toBe('This database has no tables in the extracted schemas.');
    resetMapCache();
    w!.unmount(); w = null;
    await mountMap(synthetic);
    expect(w!.find('[data-notice="empty"]').exists()).toBe(false);
  });
  it('tiles and cluster headers are focusable buttons: Enter on a tile focuses it, Enter on a header frames the cluster', async () => {
    await mountMap(synthetic);
    const c = synthetic.analysis.clusters[2]!;
    const header = w!.find(`[data-cluster="${c.id}"] [data-cluster-header]`);
    expect(['0', '-1']).toContain(header.attributes('tabindex')); expect(header.attributes('role')).toBe('button');
    expect(header.attributes('aria-label')).toContain(c.id);
    const tile = w!.find(`[data-cluster="${c.id}"] [data-table]`);
    const id = tile.attributes('data-table')!;
    expect(tile.attributes('role')).toBe('button'); expect(['0', '-1']).toContain(tile.attributes('tabindex'));
    expect(tile.attributes('aria-label')).toContain(id);
    await tile.trigger('keydown', { key: 'Enter' });
    expect(focused).toEqual([id]);
    await header.trigger('keydown', { key: 'Enter' });
    expect(view.value.c).toBe(c.id);
  });
  it('hidden tables are not drawn; dimmed ones are drawn faded', async () => {
    const c = synthetic.analysis.clusters[2]!;
    await mountMap(synthetic);
    const tiles = w!.findAll(`[data-cluster="${c.id}"] [data-table]`).map((t) => t.attributes('data-table')!);
    const [a, b] = tiles;
    w!.unmount(); w = null;
    await mountMap(synthetic, { hidden: new Set([a!]), dimmedTables: new Set([b!]) });
    expect(w!.find(`[data-table="${a}"]`).exists()).toBe(false);
    expect(w!.find(`[data-table="${b}"]`).classes()).toContain('dimmed');
  });
  it('exposes navigable tiles in world coordinates, limited to the framed cluster', async () => {
    await mountMap(synthetic);
    const vm = w!.vm as unknown as { navScene: { nodes: Array<{ id: string; x: number; y: number }>; bounds: unknown } | null };
    const all = vm.navScene!.nodes.length;
    const c = synthetic.analysis.clusters[2]!;
    view.value = { ...view.value, c: c.id }; await flush();
    const framed = vm.navScene!.nodes;
    expect(framed.length).toBeLessThan(all);
    const cl = w!.find(`[data-cluster="${c.id}"]`).attributes('transform')!.match(/translate\(([-\d.e]+) ([-\d.e]+)\)/)!;
    const first = w!.find(`[data-cluster="${c.id}"] [data-table]`);
    const t = first.attributes('transform')!.match(/translate\(([-\d.e]+) ([-\d.e]+)\)/)!;
    const node = framed.find((n) => n.id === first.attributes('data-table'))!;
    expect(node.x).toBeCloseTo(Number(cl[1]) + Number(t[1])); expect(node.y).toBeCloseTo(Number(cl[2]) + Number(t[2]));
  });
  it('the whole map is one tab stop: the selected tile, else the last focused item, else the first header in reading order', async () => {
    await mountMap(synthetic);
    const stops = () => w!.findAll('[tabindex="0"]').map((e) => e.attributes('data-table') ?? `header:${e.element.closest('[data-cluster]')!.getAttribute('data-cluster')}`);
    const scene = (w!.vm as unknown as { navScene: { nodes: NavNode[] } }).navScene;
    const headers = scene.nodes.filter((n) => n.kind === 'cluster').sort((p, q) => p.y - q.y || p.x - q.x);
    expect(stops()).toEqual([`header:${headers[0]!.id.slice('cluster:'.length)}`]);
    const c = synthetic.analysis.clusters[2]!;
    const ids = w!.findAll(`[data-cluster="${c.id}"] [data-table]`).map((t) => t.attributes('data-table')!);
    view.value = { ...view.value, sel: ids[0]! }; await flush();
    expect(stops()).toEqual([ids[0]]);
    expect(w!.find(`[data-table="${ids[0]}"]`).attributes('aria-current')).toBe('true');
    expect(w!.find(`[data-table="${ids[1]}"]`).attributes('aria-current')).toBeUndefined();
    // Focus moved by arrows to a header: with the selection cleared, the last focused item keeps the stop.
    (w!.find(`[data-cluster="${c.id}"] [data-cluster-header]`).element as SVGElement).focus(); view.value = { ...view.value, sel: null }; await flush();
    expect(stops()).toEqual([`header:${c.id}`]);
    (w!.find(`[data-table="${ids[2]}"]`).element as SVGElement).focus(); await flush();
    expect(stops()).toEqual([ids[2]]);
  });
  it('arrows move between headers and tiles; a framed cluster confines them to its header and tiles', async () => {
    await mountMap(synthetic);
    const vm = w!.vm as unknown as { navScene: { nodes: NavNode[] } };
    const c = synthetic.analysis.clusters[2]!;
    const hid = `cluster:${c.id}`;
    const down = nextInDirection(vm.navScene.nodes, hid, 'down');
    const ids = new Set(w!.findAll(`[data-cluster="${c.id}"] [data-table]`).map((t) => t.attributes('data-table')!));
    expect(ids.has(down!)).toBe(true); // header → a tile of its cluster
    expect(nextInDirection(vm.navScene.nodes, down!, 'up')).toBe(hid); // top-row tile → its header
    view.value = { ...view.value, c: c.id }; await flush();
    const framed = vm.navScene.nodes;
    expect(new Set(framed.map((n) => n.id))).toEqual(new Set([hid, ...ids]));
    expect(nextInDirection(framed, hid, 'up')).toBeNull(); // nothing outside the framed cluster
  });
  it('cluster headers count only the drawn (not hidden) tables', async () => {
    const c = synthetic.analysis.clusters[2]!;
    await mountMap(synthetic);
    const ids = w!.findAll(`[data-cluster="${c.id}"] [data-table]`).map((t) => t.attributes('data-table')!);
    w!.unmount(); w = null;
    await mountMap(synthetic, { hidden: new Set([ids[0]!]) });
    view.value = { ...view.value, c: c.id }; await new Promise((r) => setTimeout(r, 400)); await flush(); // framed: header text is drawn
    const header = w!.find(`[data-cluster="${c.id}"] [data-cluster-header]`);
    const n = String(ids.length - 1);
    expect(header.find('.count').text()).toBe(n);
    expect(header.attributes('aria-label')).toContain(`${n} tables`);
    expect(header.find('title').text()).toContain(`${n} tables`);
  });
  describe('cleanup lens', () => {
    const tiles = () => w!.findAll('g.tile');
    const positions = () => Object.fromEntries(tiles().map((t) => [t.attributes('data-table'), t.attributes('transform')]));
    it('ghosts strong candidates only under the cleanup lens, and never moves a tile', async () => {
      await mountMap(synthetic, { lens: 'structure' });
      expect(tiles().length).toBeGreaterThan(100);
      expect(tiles().some((t) => t.classes().includes('ghost'))).toBe(false);
      expect(w!.find('[data-findings]').exists()).toBe(false);
      const before = positions();
      const clusterBefore = w!.findAll('[data-cluster]').map((c) => c.attributes('transform'));
      const keysBefore = Object.keys(sessionStorage);
      await w!.setProps({ lens: 'cleanup' }); await flush();
      expect(tiles().some((t) => t.classes().includes('ghost'))).toBe(true);
      expect(tiles().some((t) => t.classes().includes('band-0'))).toBe(true);
      expect(positions()).toEqual(before);
      expect(w!.findAll('[data-cluster]').map((c) => c.attributes('transform'))).toEqual(clusterBefore);
      expect(Object.keys(sessionStorage)).toEqual(keysBefore);
    });
    it('a cleanup-lens mount reuses the scene stored by a structure-lens mount', async () => {
      await mountMap(synthetic, { lens: 'structure' });
      const before = positions();
      w!.unmount(); w = null; resetMapCache(); layoutCalls.length = 0;
      await mountMap(synthetic, { lens: 'cleanup' });
      expect(layoutCalls).toHaveLength(0);
      expect(positions()).toEqual(before);
    });
    it('cluster headers carry the number of drawn tables with findings', async () => {
      await mountMap(synthetic, { lens: 'cleanup' });
      const flagged = new Set(synthetic.analysis.findings.filter((f) => f.category === 'cleanup').map((f) => f.subject.table));
      const headers = w!.findAll('[data-cluster]');
      let total = 0;
      for (const c of headers) {
        const cluster = synthetic.analysis.clusters.find((x) => x.id === c.attributes('data-cluster'))!;
        const n = Number(c.find('[data-cluster-header]').attributes('data-findings'));
        expect(n).toBe(cluster.tables.filter((t) => flagged.has(t)).length);
        total += n;
      }
      expect(total).toBeGreaterThan(0);
    });
    it('dismissed findings are ignored by the map styling', async () => {
      const ghostFinding = synthetic.analysis.findings.find((f) => f.severity === 'high' && f.confidence === 'high')!;
      const dismissed = new Set(synthetic.analysis.findings.filter((f) => f.subject.table === ghostFinding.subject.table).map((f) => f.id));
      await mountMap(synthetic, { lens: 'cleanup', dismissed });
      const t = w!.find(`g.tile[data-table="${ghostFinding.subject.table}"]`);
      expect(t.classes()).toContain('band-0');
      expect(t.classes()).not.toContain('ghost');
    });
    it('dismissed findings drop out of the cluster header counts and the overview chip counts', async () => {
      const cleanup = synthetic.analysis.findings.filter((f) => f.category === 'cleanup');
      const flagged = (dis: Set<string>) => new Set(cleanup.filter((f) => !dis.has(f.id)).map((f) => f.subject.table));
      // A cluster with at least two flagged tables, so its chip stays drawn after one is cleared.
      const cluster = synthetic.analysis.clusters.find((c) => c.tables.filter((t) => flagged(new Set()).has(t)).length >= 2)!;
      const table = cluster.tables.find((t) => flagged(new Set()).has(t))!;
      const dismissed = new Set(cleanup.filter((f) => f.subject.table === table).map((f) => f.id));
      const before = cluster.tables.filter((t) => flagged(new Set()).has(t)).length;
      await mountMap(synthetic, { lens: 'cleanup' });
      const header = () => w!.find(`[data-cluster="${cluster.id}"] [data-cluster-header]`);
      expect(header().attributes('data-findings')).toBe(String(before));
      expect(w!.find(`[data-overview-pill="${cluster.id}"]`).text()).toBe(String(before));
      await w!.setProps({ dismissed }); await flush();
      expect(header().attributes('data-findings')).toBe(String(before - 1));
      expect(w!.find(`[data-overview-pill="${cluster.id}"]`).text()).toBe(String(before - 1));
    }, 30_000);
    it('zoomed out, each overview label carries its cluster\'s share of flagged tables as a tinted chip and a count pill', async () => {
      await mountMap(synthetic, { lens: 'cleanup' });
      expect(w!.find('svg > g').attributes('data-lod')).toBe('names');
      const flagged = new Set(synthetic.analysis.findings.filter((f) => f.category === 'cleanup').map((f) => f.subject.table));
      let chips = 0;
      for (const c of synthetic.analysis.clusters) {
        const n = c.tables.filter((t) => flagged.has(t)).length;
        const chip = w!.find(`[data-overview-chip="${c.id}"]`);
        if (n === 0) { expect(chip.exists(), c.id).toBe(false); continue; }
        chips++;
        expect(chip.classes()).toContain(`band-${clusterBand(n / c.tables.length)}`);
        expect(w!.find(`[data-overview-pill="${c.id}"]`).text()).toBe(String(n));
      }
      expect(chips).toBeGreaterThan(10);
      // Several bands are in use, so the map tells dense clusters from sparse ones.
      expect(new Set(w!.findAll('[data-overview-chip]').map((e) => e.classes().find((x) => x.startsWith('band-')))).size).toBeGreaterThan(1);
    });
    it('under the structure lens, overview labels have no chips or pills', async () => {
      await mountMap(synthetic, { lens: 'structure' });
      expect(w!.findAll('[data-overview-label]').length).toBeGreaterThan(10);
      expect(w!.find('[data-overview-chip]').exists()).toBe(false);
      expect(w!.find('[data-overview-pill]').exists()).toBe(false);
    });
    it('a hub cluster header with findings still fits its cluster width', async () => {
      const hub = 'core:users';
      view.value = { ...DEFAULT_VIEW, c: hub };
      // A long (renamed) cluster name, so the name has to give way to the suffixes.
      await mountMap(synthetic, { lens: 'cleanup', clusterNames: { [hub]: 'customer accounts and organisation membership records' } });
      const c = w!.find(`[data-cluster="${hub}"]`);
      const text = c.find('[data-cluster-header] text');
      expect(text.text()).toContain('linked to');
      expect(text.text()).toContain('with findings');
      const width = Number(c.find('rect.box').attributes('width'));
      // The header's own budget: 7.4 px per character after 28 px of padding.
      expect(text.text().length).toBeLessThanOrEqual(Math.floor((width - 28) / 7.4));
    });
    it('a document without statistics draws no hatching', async () => {
      const { stats: _s, ...rest } = synthetic;
      await mountMap(rest as SchemaDocument, { lens: 'cleanup' });
      expect(tiles().some((t) => t.classes().includes('no-stats'))).toBe(false);
    });
    it('tables missing from a stats-bearing document are hatched; views never are', async () => {
      const drop = synthetic.catalog.tables[0]!.id;
      const { [drop]: _d, ...kept } = synthetic.stats!.tables;
      await mountMap({ ...synthetic, stats: { ...synthetic.stats!, tables: kept } } as SchemaDocument, { lens: 'cleanup' });
      expect(tiles().filter((t) => t.classes().includes('no-stats')).map((t) => t.attributes('data-table'))).toEqual([drop]);
    });
  });
});
