import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { ref, computed, nextTick, type Ref } from 'vue';
import { parseDocument, type SchemaDocument } from '@flowerd/core/browser';
import { useFocusScene, focusViewKey } from '../app/composables/useFocusScene';
import { gridLayout } from '../app/utils/layoutClient';
import { DEFAULT_VIEW, type ViewState } from '../app/utils/viewState';
import type { LayoutRequest, LayoutResult } from '../app/utils/layoutTypes';

const doc = parseDocument(JSON.parse(readFileSync(new URL('../../../packages/core/fixtures/tiny.json', import.meta.url), 'utf8')));
const flush = async () => { for (let i = 0; i < 5; i++) { await Promise.resolve(); await nextTick(); } };

function fakeClient(opts: { hold?: boolean } = {}) {
  const calls: LayoutRequest[] = []; const held: Array<() => void> = [];
  return {
    calls, release: () => held.splice(0).forEach((f) => f()),
    layout(req: LayoutRequest): Promise<LayoutResult> {
      calls.push(req);
      const r = { id: req.id, graph: gridLayout(req.graph), ms: 42, fallback: false };
      return opts.hold ? new Promise((res) => held.push(() => res(r))) : Promise.resolve(r);
    },
  };
}
function setup(initial: Partial<ViewState>, client: ReturnType<typeof fakeClient>) {
  const st = ref<ViewState>({ ...DEFAULT_VIEW, view: 'focus', ...initial });
  const personal = { hidden: ref(new Set<string>()), unfolded: ref(new Set<string>()) };
  const docRef = ref(doc) as Ref<SchemaDocument | null>;
  const r = useFocusScene(docRef, computed(() => st.value), personal, client);
  return { st, personal, docRef, ...r };
}

describe('focusViewKey', () => {
  it('sorts hidden and unfolded sets so the key is order independent', () => {
    const s = { t: 'a.b', d: 1 as const, audit: true, junction: false, views: true };
    expect(focusViewKey(s, new Set(['y', 'x']), new Set(), 'fp')).toBe(focusViewKey(s, new Set(['x', 'y']), new Set(), 'fp'));
  });
  it('includes the document fingerprint', () => {
    const s = { t: 'a.b', d: 1 as const, audit: true, junction: false, views: true };
    expect(focusViewKey(s, new Set(), new Set(), 'fp1')).not.toBe(focusViewKey(s, new Set(), new Set(), 'fp2'));
  });
});

describe('useFocusScene', () => {
  it('lays out the neighbourhood, records layout ms and exposes the scene', async () => {
    const c = fakeClient(); const f = setup({ t: 'app.users' }, c);
    await flush();
    expect(c.calls).toHaveLength(1);
    expect(f.scene.value?.nodes.map((n) => n.id)).toContain('app.users');
    expect(f.layoutMs.value).toBe(42); expect(f.busy.value).toBe(false);
  });
  it('selection changes do not trigger a new layout; revisiting a view key hits the cache', async () => {
    const c = fakeClient(); const f = setup({ t: 'app.users' }, c);
    await flush();
    f.st.value = { ...f.st.value, sel: 'app.teams' }; await flush();
    expect(c.calls).toHaveLength(1);
    f.st.value = { ...f.st.value, d: 2 }; await flush();
    expect(c.calls).toHaveLength(2);
    f.st.value = { ...f.st.value, d: 1 }; await flush();
    expect(c.calls).toHaveLength(2);
  });
  it('passes previous positions when the focus table is unchanged, not when it changes', async () => {
    const c = fakeClient(); const f = setup({ t: 'app.users' }, c);
    await flush();
    f.st.value = { ...f.st.value, d: 2 }; await flush();
    expect(c.calls[1]!.graph.layoutOptions?.['elk.layered.crossingMinimization.strategy']).toBe('INTERACTIVE');
    // Cycle breaking and layering stay at their defaults so parents stay left of children (spec 8.2).
    expect(c.calls[1]!.graph.layoutOptions?.['elk.layered.layering.strategy']).toBeUndefined();
    expect(c.calls[1]!.graph.layoutOptions?.['elk.layered.cycleBreaking.strategy']).toBeUndefined();
    f.st.value = { ...f.st.value, t: 'app.teams', d: 1 }; await flush();
    expect(c.calls[2]!.graph.layoutOptions?.['elk.layered.crossingMinimization.strategy']).toBeUndefined();
  });
  it('passes previous positions when a hub in the scene is expanded (becomes the focus)', async () => {
    const c = fakeClient(); const f = setup({ t: 'app.teams' }, c);
    f.docRef.value = { ...doc, analysis: { ...doc.analysis, hubs: [{ ...({} as SchemaDocument['analysis']['hubs'][number]), table: 'app.users' }] } };
    await flush();
    const before = c.calls.length;
    expect(f.scene.value?.nodes.map((n) => n.id)).toContain('app.users');
    f.st.value = { ...f.st.value, t: 'app.users', d: 1 }; await flush();
    expect(c.calls[before]!.graph.layoutOptions?.['elk.layered.crossingMinimization.strategy']).toBe('INTERACTIVE');
  });
  it('a different document (fingerprint) does not reuse a cached layout', async () => {
    const c = fakeClient(); const f = setup({ t: 'app.users' }, c);
    await flush();
    const other = { ...doc, catalog: { ...doc.catalog, database: { ...doc.catalog.database, fingerprint: 'other' } } };
    f.docRef.value = other; await flush();
    expect(c.calls).toHaveLength(2);
    expect(c.calls[1]!.id).toContain('other');
  });
  it('caps the cache at 50 entries, evicting the oldest', async () => {
    const c = fakeClient(); const f = setup({ t: 'app.users' }, c);
    await flush();
    for (let i = 0; i < 50; i++) { f.personal.hidden.value = new Set([`x.h${i}`]); await flush(); }
    expect(c.calls).toHaveLength(51);
    f.personal.hidden.value = new Set(['x.h49']); await flush();
    expect(c.calls).toHaveLength(51); // still cached
    f.personal.hidden.value = new Set(); await flush();
    expect(c.calls).toHaveLength(52); // the first entry was evicted
  });
  it('a superseded layout result is discarded', async () => {
    const c = fakeClient({ hold: true }); const f = setup({ t: 'app.users' }, c);
    await flush();
    f.st.value = { ...f.st.value, t: 'app.teams' }; await flush();
    c.release(); await flush();
    expect(c.calls).toHaveLength(2);
    expect(f.scene.value?.nodes.map((n) => n.id)).toContain('app.teams');
    expect(f.busy.value).toBe(false);
  });
  it('view dependencies are traversed and drawn only when views are on', async () => {
    const c = fakeClient(); const f = setup({ t: 'app.tasks', views: true }, c);
    await flush();
    expect(f.scene.value?.edges.some((e) => e.meta.kind === 'view')).toBe(true);
    f.st.value = { ...f.st.value, views: false }; await flush();
    expect(f.scene.value?.edges.some((e) => e.meta.kind === 'view')).toBe(false);
  });
  it('a view focus traverses and draws view dependencies even when views are off, without changing the state', async () => {
    const c = fakeClient(); const f = setup({ t: 'app.open_tasks', views: false }, c);
    await flush();
    expect(f.scene.value?.nodes.map((n) => n.id)).toContain('app.tasks');
    expect(f.scene.value?.edges.some((e) => e.meta.kind === 'view')).toBe(true);
    expect(f.st.value.views).toBe(false);
  });
  it('a rejected layout falls back to the grid scene with the fallback flag and clears busy', async () => {
    const calls: LayoutRequest[] = [];
    const rejecting = { calls, release: () => {}, layout: async (req: LayoutRequest): Promise<LayoutResult> => { calls.push(req); throw new Error('worker exploded'); } };
    const warn = console.warn; console.warn = () => {};
    try {
      const f = setup({ t: 'app.users' }, rejecting);
      await flush();
      expect(f.fallback.value).toBe(true); expect(f.busy.value).toBe(false);
      expect(f.scene.value?.nodes.map((n) => n.id)).toContain('app.users');
      expect(f.scene.value?.edges.length).toBeGreaterThan(0); // straight edges between grid cells
    } finally { console.warn = warn; }
  });
  it('a graph-building failure falls back to a bare grid of the neighbourhood and clears busy', async () => {
    const broken = structuredClone(doc);
    broken.catalog.columns = broken.catalog.columns.map((c) => (c.table === 'app.users' ? { ...c, name: null as unknown as string } : c));
    const c = fakeClient();
    const warn = console.warn; console.warn = () => {};
    try {
      const st = ref<ViewState>({ ...DEFAULT_VIEW, view: 'focus', t: 'app.users' });
      const f = useFocusScene(ref(broken) as Ref<SchemaDocument | null>, computed(() => st.value), { hidden: ref(new Set<string>()), unfolded: ref(new Set<string>()) }, c);
      await flush();
      expect(f.fallback.value).toBe(true); expect(f.busy.value).toBe(false);
      expect(f.scene.value?.nodes.map((n) => n.id).sort()).toEqual([...f.nb.value!.tables].sort());
    } finally { console.warn = warn; }
  });
  it('unfolding a table re-lays out; hiding a table drops it', async () => {
    const c = fakeClient(); const f = setup({ t: 'app.users' }, c);
    await flush();
    f.personal.unfolded.value = new Set(['app.users']); await flush();
    expect(c.calls).toHaveLength(2);
    f.personal.hidden.value = new Set(['app.teams']); await flush();
    expect(f.scene.value?.nodes.map((n) => n.id)).not.toContain('app.teams');
  });
});
