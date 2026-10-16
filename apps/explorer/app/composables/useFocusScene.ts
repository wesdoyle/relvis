import { computed, shallowRef, ref, watch, type ComputedRef, type Ref } from 'vue';
import { neighborhood, type Neighborhood, type SchemaDocument } from '@flowerd/core/browser';
import type { ViewState } from '../utils/viewState';
import type { LayoutRequest, LayoutResult } from '../utils/layoutTypes';
import { buildFocusGraph, applyFocusLayout, type FocusMeta, type FocusScene } from '../utils/focusLayout';
import { useLayoutClient } from './useLayoutClient';

export const FOCUS_CAP = 40;
export const FOCUS_CACHE_MAX = 50;

declare global { interface Window { __flowerdLastLayoutMs?: number } }

type LayoutFn = { layout: (req: LayoutRequest) => Promise<LayoutResult> };
type Personal = { hidden: Ref<Set<string>>; unfolded: Ref<Set<string>> };

/** Cache key for one focus layout: everything that changes what is laid out, nothing else (selection is excluded). */
export function focusViewKey(s: Pick<ViewState, 't' | 'd' | 'audit' | 'junction' | 'views'>, hidden: Set<string>, unfolded: Set<string>, fingerprint: string): string {
  return `${fingerprint}|${s.t}|${s.d}|${s.audit}|${s.junction}|${s.views}|${[...hidden].sort()}|${[...unfolded].sort()}`;
}

export function useFocusScene(doc: Ref<SchemaDocument | null>, state: ComputedRef<ViewState>, personal: Personal, client?: LayoutFn) {
  const scene = shallowRef<FocusScene | null>(null); const meta = shallowRef<FocusMeta | null>(null);
  const busy = ref(false); const fallback = ref(false); const layoutMs = ref(0);
  const cache = new Map<string, { scene: FocusScene; meta: FocusMeta; fallback: boolean; ms: number }>();
  let lastFocus: string | null = null; let seq = 0;

  // String computeds only notify dependents when their value changes, so a selection change (a new state object)
  // neither recomputes the neighbourhood nor re-runs the layout watcher.
  const params = computed(() => { const s = state.value; return s.view === 'focus' && s.t ? JSON.stringify({ t: s.t, d: s.d, audit: s.audit, junction: s.junction, views: s.views }) : ''; });
  const key = computed(() => { if (!params.value) return ''; return focusViewKey(JSON.parse(params.value), personal.hidden.value, personal.unfolded.value, doc.value?.catalog.database.fingerprint ?? ''); });
  const nb = computed<Neighborhood | null>(() => {
    const d = doc.value; if (!d || !params.value) return null;
    const s = JSON.parse(params.value) as Pick<ViewState, 'd' | 'audit' | 'junction' | 'views'> & { t: string };
    return neighborhood(d, s.t, { depth: s.d, cap: FOCUS_CAP, hidden: personal.hidden.value, includeAudit: s.audit, collapseJunctions: s.junction, includeViews: s.views });
  });

  watch([nb, () => personal.unfolded.value], async ([n]) => {
    const d = doc.value; const k = key.value; const s = state.value;
    const my = ++seq;
    if (!d || !n) { scene.value = null; meta.value = null; busy.value = false; return; }
    const hit = cache.get(k);
    if (hit) { scene.value = hit.scene; meta.value = hit.meta; fallback.value = hit.fallback; layoutMs.value = hit.ms; busy.value = false; lastFocus = s.t; return; }
    const folded = new Set(n.tables.filter((t) => !personal.unfolded.value.has(t)));
    const previous = lastFocus === s.t && scene.value ? new Map(scene.value.nodes.map((x) => [x.id, { x: x.x, y: x.y }])) : undefined;
    const { graph, meta: m } = buildFocusGraph(d, n, { folded, ...(previous ? { previous } : {}), includeViews: s.views });
    busy.value = true;
    const result = await (client ?? useLayoutClient()).layout({ id: k, graph });
    if (my !== seq) return; // superseded by a newer view
    const sc = applyFocusLayout(result.graph, m);
    cache.set(k, { scene: sc, meta: m, fallback: result.fallback, ms: result.ms });
    // Map iteration order is insertion order, so the first key is the oldest entry.
    if (cache.size > FOCUS_CACHE_MAX) cache.delete(cache.keys().next().value!);
    scene.value = sc; meta.value = m; fallback.value = result.fallback; layoutMs.value = result.ms; busy.value = false; lastFocus = s.t;
    if (typeof window !== 'undefined') window.__flowerdLastLayoutMs = result.ms;
  }, { immediate: true });

  return { scene, meta, nb, busy, fallback, layoutMs };
}
