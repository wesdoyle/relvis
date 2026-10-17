import { computed, shallowRef, ref, watch, type ComputedRef, type Ref } from 'vue';
import { neighborhood, type Neighborhood, type SchemaDocument } from '@flowerd/core/browser';
import type { ViewState } from '../utils/viewState';
import type { LayoutRequest, LayoutResult } from '../utils/layoutTypes';
import { buildFocusGraph, bareFocusGraph, applyFocusLayout, type FocusMeta, type FocusScene } from '../utils/focusLayout';
import { gridLayout } from '../utils/layoutClient';
import { withPinned } from '../utils/pinned';
import { useLayoutClient } from './useLayoutClient';

export const FOCUS_CAP = 40;
export const FOCUS_CACHE_MAX = 50;

declare global { interface Window { __flowerdLastLayoutMs?: number } }

type LayoutFn = { layout: (req: LayoutRequest) => Promise<LayoutResult> };
type Personal = { hidden: Ref<Set<string>>; unfolded: Ref<Set<string>>; pinned?: Ref<Set<string>> };

/** Cache key for one focus layout: everything that changes what is laid out, nothing else (selection is excluded). */
export function focusViewKey(s: Pick<ViewState, 't' | 'd' | 'audit' | 'junction' | 'views'>, hidden: Set<string>, unfolded: Set<string>, fingerprint: string, pinned: Set<string> = new Set()): string {
  return `${fingerprint}|${s.t}|${s.d}|${s.audit}|${s.junction}|${s.views}|${[...hidden].sort()}|${[...unfolded].sort()}${pinned.size ? `|pin:${[...pinned].sort()}` : ''}`;
}

const gridResult = (id: string, graph: LayoutRequest['graph']): LayoutResult => ({ id, graph: gridLayout(graph), ms: 0, fallback: true });

export function useFocusScene(doc: Ref<SchemaDocument | null>, state: ComputedRef<ViewState>, personal: Personal, client?: LayoutFn) {
  const scene = shallowRef<FocusScene | null>(null); const meta = shallowRef<FocusMeta | null>(null);
  const busy = ref(false); const fallback = ref(false); const layoutMs = ref(0);
  const cache = new Map<string, { scene: FocusScene; meta: FocusMeta; fallback: boolean; ms: number }>();
  let lastFocus: string | null = null; let seq = 0;

  // String computeds only notify dependents when their value changes, so a selection change (a new state object)
  // neither recomputes the neighbourhood nor re-runs the layout watcher.
  // A view or materialized view focus always shows what it reads from: views are implied for that neighbourhood
  // only; the shared state (and its toggle) is left as it is.
  const viewIds = computed(() => new Set((doc.value?.catalog.tables ?? []).filter((t) => t.kind === 'view' || t.kind === 'materialized_view').map((t) => t.id)));
  const params = computed(() => {
    const s = state.value; if (s.view !== 'focus' || !s.t) return '';
    return JSON.stringify({ t: s.t, d: s.d, audit: s.audit, junction: s.junction, views: s.views || viewIds.value.has(s.t) });
  });
  const key = computed(() => { if (!params.value) return ''; return focusViewKey(JSON.parse(params.value), personal.hidden.value, personal.unfolded.value, doc.value?.catalog.database.fingerprint ?? '', personal.pinned?.value); });
  const nb = computed<Neighborhood | null>(() => {
    const d = doc.value; if (!d || !params.value) return null;
    const s = JSON.parse(params.value) as Pick<ViewState, 'd' | 'audit' | 'junction' | 'views'> & { t: string };
    const o = { depth: s.d, cap: FOCUS_CAP, hidden: personal.hidden.value, includeAudit: s.audit, collapseJunctions: s.junction, includeViews: s.views };
    const base = neighborhood(d, s.t, o);
    return personal.pinned ? withPinned(d, base, personal.pinned.value, o, s.t) : base;
  });

  watch([nb, () => personal.unfolded.value], async ([n]) => {
    const d = doc.value; const k = key.value; const s = state.value;
    const views = params.value ? (JSON.parse(params.value) as { views: boolean }).views : s.views;
    const my = ++seq;
    if (!d || !n) { scene.value = null; meta.value = null; busy.value = false; return; }
    const hit = cache.get(k);
    if (hit) { scene.value = hit.scene; meta.value = hit.meta; fallback.value = hit.fallback; layoutMs.value = hit.ms; busy.value = false; lastFocus = s.t; return; }
    const folded = new Set(n.tables.filter((t) => !personal.unfolded.value.has(t)));
    // Seed ELK with the previous positions (spec 8.2) when the same focus is re-laid out (depth, filters) and when a hub
    // in the previous scene is expanded (it becomes the focus), so tables already on screen keep their relative order.
    const prev = scene.value;
    const hubExpanded = !!prev && !!s.t && d.analysis.hubs.some((h) => h.table === s.t) && prev.nodes.some((x) => x.id === s.t);
    const previous = prev && (lastFocus === s.t || hubExpanded) ? new Map(prev.nodes.map((x) => [x.id, { x: x.x, y: x.y }])) : undefined;
    // Any failure (graph building, a rejected layout, applying the result) falls back to the grid scene with the
    // fallback notice, as the map does; busy is always cleared.
    let built: ReturnType<typeof buildFocusGraph>; let failed = false;
    try { built = buildFocusGraph(d, n, { folded, ...(previous ? { previous } : {}), includeViews: views }); }
    catch (e) { console.warn('focus graph failed; using grid fallback', e); built = bareFocusGraph(n); failed = true; }
    const { graph, meta: m } = built;
    busy.value = true;
    let result: LayoutResult;
    try { result = failed ? gridResult(k, graph) : await (client ?? useLayoutClient()).layout({ id: k, graph }); }
    catch (e) { console.warn('focus layout failed; using grid fallback', e); result = gridResult(k, graph); }
    if (my !== seq) return; // superseded by a newer view
    let sc: FocusScene;
    try { sc = applyFocusLayout(result.graph, m); }
    catch (e) { console.warn('focus layout result unusable; using grid fallback', e); result = gridResult(k, graph); sc = applyFocusLayout(result.graph, m); }
    finally { busy.value = false; }
    cache.set(k, { scene: sc, meta: m, fallback: result.fallback, ms: result.ms });
    // Map iteration order is insertion order, so the first key is the oldest entry.
    if (cache.size > FOCUS_CACHE_MAX) cache.delete(cache.keys().next().value!);
    scene.value = sc; meta.value = m; fallback.value = result.fallback; layoutMs.value = result.ms; lastFocus = s.t;
    if (typeof window !== 'undefined') window.__flowerdLastLayoutMs = result.ms;
  }, { immediate: true });

  return { scene, meta, nb, busy, fallback, layoutMs };
}
