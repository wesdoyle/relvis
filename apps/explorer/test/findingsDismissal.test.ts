// @vitest-environment happy-dom
// The index page with the real map, focus view, inspector and Findings panel (layout from the in-process grid, view state
// and router faked): a dismissal reaches every view and survives a remount from stored personal state.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { computed, nextTick, ref } from 'vue';
import { parseDocument, type SchemaDocument } from '@verdant/core/browser';
import { gridLayout } from '../app/utils/layoutClient';
import { DEFAULT_VIEW, type ViewState } from '../app/utils/viewState';
import type { LayoutRequest, LayoutResult } from '../app/utils/layoutTypes';

const raw = JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/tiny.json'), 'utf8')) as SchemaDocument;
raw.analysis.findings = [
  { id: 'unused-table:app.teams', rule: 'unused-table', category: 'cleanup', subject: { kind: 'table', id: 'app.teams', table: 'app.teams' }, severity: 'high', confidence: 'high', summary: 'No reads.', evidence: ['No reads in 212 days.'] },
  { id: 'orphan-table:app.profiles', rule: 'orphan-table', category: 'cleanup', subject: { kind: 'table', id: 'app.profiles', table: 'app.profiles' }, severity: 'low', confidence: 'high', summary: 'No relationships.', evidence: ['No foreign keys.'] },
];
const doc = parseDocument(raw);

const view = ref<ViewState>({ ...DEFAULT_VIEW });
const update = (p: Partial<ViewState>) => { view.value = { ...view.value, ...p }; };
vi.mock('../app/composables/useViewState', () => ({
  useViewState: () => ({ state: computed(() => view.value), update, focus: (t: string) => update({ view: 'focus', t, c: null }), notices: computed(() => []), toMap: () => update({ view: 'map', t: null }) }),
}));
vi.mock('../app/composables/useSchemaDocument', () => ({
  useSchemaDocument: () => ({ doc: ref(doc), error: ref(null), loading: ref(false), mode: ref('static'), reload: async () => {} }),
}));
vi.mock('../app/composables/useLayoutClient', () => ({
  useLayoutClient: () => ({ layout: async (req: LayoutRequest): Promise<LayoutResult> => ({ id: req.id, graph: gridLayout(req.graph), ms: 1, fallback: false }) }),
}));
vi.mock('#app/composables/router', () => {
  const router = { resolve: (to: string | { path: string; query: Record<string, unknown> }) => ({ fullPath: typeof to === 'string' ? to : to.path, query: {} }), replace: () => {}, back: () => {} };
  return { useRouter: () => router, useRoute: () => ({ path: '/', query: {} }) };
});
vi.mock('#app/composables/pages', () => ({ definePageMeta: () => {} }));
const { default: Index } = await import('../app/pages/index.vue');
const { resetMapCache } = await import('../app/components/MapView.vue');

const flush = async () => { for (let i = 0; i < 6; i++) { await Promise.resolve(); await nextTick(); } };
const settle = async () => { await flush(); await new Promise((r) => setTimeout(r, 300)); await flush(); };
beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 3000, bottom: 2000, width: 3000, height: 2000, toJSON() {} }) as DOMRect;
});
let w: VueWrapper | null = null;
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); resetMapCache(); view.value = { ...DEFAULT_VIEW }; });
afterEach(() => { w?.unmount(); w = null; });

describe('dismissing a finding from the Findings panel', () => {
  it('opening the Findings tab under the Structure lens switches to Cleanup; the badge counts non-dismissed findings', async () => {
    w = mount(Index, { attachTo: document.body }); await settle();
    expect(view.value.lens).toBe('structure');
    const tab = () => w!.find('[role="tab"][data-tab="findings"]');
    expect(tab().find('[data-count]').text()).toBe('2');
    await tab().trigger('click'); await flush();
    expect(view.value.lens).toBe('cleanup');
    expect(w.find('.findings-panel').exists()).toBe(true);
    // Choosing a lens does not change the tab.
    update({ lens: 'structure' }); await flush();
    expect(w.find('.findings-panel').exists()).toBe(true);
  }, 30_000);
  it('removes it from the panel, the map ghost, the focus subtitle and the inspector, and it stays dismissed after a remount', async () => {
    view.value = { ...DEFAULT_VIEW, lens: 'cleanup' };
    w = mount(Index, { attachTo: document.body }); await settle();
    const tile = () => w!.find('g.tile[data-table="app.teams"]');
    expect(tile().classes()).toContain('ghost');
    await w.find('[role="tab"][data-tab="findings"]').trigger('click'); await flush();
    await w.find('[data-row="unused-table:app.teams"] button[data-action="dismiss"]').trigger('click'); await flush();
    expect(w.find('button[data-finding="unused-table:app.teams"]').exists()).toBe(false);
    expect(w.find('[role="tab"][data-tab="findings"] [data-count]').text()).toBe('1');
    expect(tile().classes()).not.toContain('ghost');

    // In the focus view the table has no ghost box or subtitle; the inspector's Health section marks the finding dismissed.
    update({ view: 'focus', t: 'app.teams', sel: 'app.teams' }); await settle();
    const box = w.find('[data-table="app.teams"]');
    expect(box.exists()).toBe(true);
    expect(box.classes()).not.toContain('ghost');
    expect(box.find('[data-subtitle]').exists()).toBe(false);
    await w.find('[role="tab"][data-tab="inspector"]').trigger('click'); await flush();
    expect(w.find('.inspector [data-finding="unused-table:app.teams"]').text()).toContain('Dismissed');
    await w.find('[role="tab"][data-tab="findings"]').trigger('click'); await flush();

    // Persisted: after the debounced save, a fresh mount reads the dismissal back.
    await new Promise((r) => setTimeout(r, 250));
    w.unmount(); w = null; resetMapCache();
    view.value = { ...DEFAULT_VIEW, lens: 'cleanup' };
    w = mount(Index, { attachTo: document.body }); await settle();
    expect(w.find('g.tile[data-table="app.teams"]').classes()).not.toContain('ghost');
    expect(w.find('.findings-panel').exists()).toBe(true); // the tab is remembered too
    expect(w.find('button[data-finding="unused-table:app.teams"]').exists()).toBe(false);
    await w.find('input[data-filter="show-dismissed"]').setValue(true);
    await w.find('[data-row="unused-table:app.teams"] button[data-action="restore"]').trigger('click'); await flush();
    expect(w.find('g.tile[data-table="app.teams"]').classes()).toContain('ghost');
  }, 30_000);
});
