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

const view = ref<ViewState>({ ...DEFAULT_VIEW });
const layoutCalls: LayoutRequest[] = [];
vi.mock('../app/composables/useViewState', () => ({
  useViewState: () => ({ state: computed(() => view.value), update: (p: Partial<ViewState>) => { view.value = { ...view.value, ...p }; }, focus: () => {}, notices: computed(() => []), toMap: () => {} }),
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
beforeEach(() => { resetMapCache(); layoutCalls.length = 0; view.value = { ...DEFAULT_VIEW }; });
afterEach(() => { w?.unmount(); w = null; });
const transform = () => w!.find('svg > g').attributes('transform');
const mountMap = async (doc: SchemaDocument) => { w = mount(MapView, { props: { doc }, attachTo: document.body }); await flush(); await new Promise((r) => setTimeout(r, 300)); await flush(); };

describe('MapView', () => {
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
});
