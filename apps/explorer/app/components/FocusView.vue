<script setup lang="ts">
import type { SchemaDocument } from '@verdant/core/browser';
import { clusterHue } from '~/utils/palette';
import type { FocusScene } from '~/utils/focusLayout';
import { openingRect, type Rect } from '~/utils/viewport';
import type { NavScene, NavigableViewExpose } from '~/utils/spatialNav';
import { resolveSelection } from '~/utils/selection';
import { edgeTooltip } from '~/utils/edgeTooltip';
import { prefersReducedMotion } from '~/utils/motion';
import { ANIMATION_MS } from '~/composables/useCanvas';
import { FOCUS_CAP } from '~/composables/useFocusScene';
import { cleanupSubtitle, cleanupView } from '~/utils/cleanupLens';
import { focusCounts, hiddenNearby, type StatusCounts } from '~/utils/statusCounts';

const props = defineProps<{ doc: SchemaDocument; hidden: Set<string>; unfolded: Set<string>; pinned?: Set<string>; pathTables?: Set<string>; pathEdges?: Set<string>; dimmedTables?: Set<string>; lens?: 'structure' | 'cleanup'; dismissed?: Set<string> }>();
const emit = defineEmits<{ toggleFold: [id: string] }>();
const noPins = new Set<string>();
const { state, update, focus } = useViewState();
const { scene, meta, nb, busy, fallback } = useFocusScene(toRef(props, 'doc'), state, { hidden: toRef(props, 'hidden'), unfolded: toRef(props, 'unfolded'), pinned: computed(() => props.pinned ?? noPins) });
const canvas = ref<{ fit: (b: FocusScene['bounds']) => void; centerOn: (x: number, y: number, animate?: boolean) => Promise<void>; size: { w: number; h: number }; visibleRect: Rect } | null>(null);
// A new scene opens on the focus table and its direct neighbours, or on the focus table alone at a readable scale when
// they do not fit (see openingRect); F and a background double-click fit the whole scene.
function showScene(s: FocusScene) {
  const c = canvas.value; if (!c) return;
  const t = state.value.t;
  const focusNode = s.nodes.find((n) => n.id === t);
  if (!focusNode || c.size.w <= 1) { c.fit(s.bounds); return; }
  const ids = new Set<string>();
  for (const e of s.edges) { if (e.meta.from === t) ids.add(e.meta.to); else if (e.meta.to === t) ids.add(e.meta.from); }
  c.fit(openingRect(s.bounds, focusNode, s.nodes.filter((n) => ids.has(n.id)), c.size.w, c.size.h));
}
// Re-fit only when the focus table or depth changed; fold, hide, audit and junction re-layouts keep the reader's transform.
let fittedFor = '';
watch(scene, (s) => {
  if (!s) return;
  const k = `${state.value.t}|${state.value.d}`;
  if (k === fittedFor) return;
  fittedFor = k; nextTick(() => showScene(s));
});
function refit() { if (scene.value) canvas.value?.fit(scene.value.bounds); }
const visibleRect = computed<Rect>(() => canvas.value?.visibleRect ?? { x: 0, y: 0, width: 0, height: 0 });
const contains = (outer: Rect, inner: Rect) => outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height;
// The minimap is only useful when part of the scene is out of view.
const showMinimap = computed(() => !!scene.value && scene.value.nodes.length > 1 && visibleRect.value.width > 0 && !contains(visibleRect.value, scene.value.bounds));
const centerOn = (x: number, y: number, animate = true): Promise<void> => canvas.value?.centerOn(x, y, animate) ?? Promise.resolve();
const navScene = computed<NavScene | null>(() => (scene.value ? { nodes: scene.value.nodes, bounds: scene.value.bounds } : null));
const hiddenHere = computed(() => {
  const s = state.value; if (!s.t) return 0;
  // The same options as useFocusScene's neighbourhood (a view focus always includes views).
  const includeViews = s.views || tables.value.get(s.t)?.kind === 'view' || tables.value.get(s.t)?.kind === 'materialized_view';
  return hiddenNearby(props.doc, s.t, s.d, props.hidden, { cap: FOCUS_CAP, includeAudit: s.audit, collapseJunctions: s.junction, includeViews });
});
const counts = computed<StatusCounts | null>(() => (scene.value ? focusCounts(scene.value, hiddenHere.value) : null));
defineExpose({ navScene, fit: refit, centerOn, visibleRect, counts } satisfies NavigableViewExpose);
// One tab stop among the tables: the selected table when it is drawn, else the focus table.
const tabStop = computed(() => { const ids = new Set(scene.value?.nodes.map((n) => n.id) ?? []); return state.value.sel && ids.has(state.value.sel) ? state.value.sel : state.value.t; });

const byTable = computed(() => {
  const d = props.doc;
  const pk = new Map<string, Set<string>>(), fk = new Map<string, Set<string>>(), idx = new Map<string, Set<string>>(), audit = new Map<string, Set<string>>();
  const add = (m: Map<string, Set<string>>, t: string, c: string) => m.set(t, (m.get(t) ?? new Set()).add(c));
  for (const k of d.catalog.constraints) {
    if (k.kind === 'primary') k.columns.forEach((c) => add(pk, k.table, c));
    if (k.kind === 'foreign') k.columns.forEach((c) => add(fk, k.table, c));
  }
  // Index mark only when the column leads the index; with expressions the leading key element may not be a column.
  for (const i of d.catalog.indexes) if (!i.expressions && i.columns[0]) add(idx, i.table, i.columns[0]);
  for (const r of d.analysis.relationships) if (r.audit) r.fromColumns.forEach((c) => add(audit, r.from, c));
  return { pk, fk, idx, audit };
});
const hubs = computed(() => new Map(props.doc.analysis.hubs.map((h) => [h.table, h.inbound])));
const tables = computed(() => new Map(props.doc.catalog.tables.map((t) => [t.id, t])));
const clusterIds = computed(() => props.doc.analysis.clusters.map((c) => c.id));
const empty = new Set<string>();
const noFindings = new Set<string>();
// The cleanup lens is styling over the layout: nothing here feeds the focus layout or its cache key, so both lenses draw
// every box at the same size and position.
const cleanup = computed(() => {
  if (props.lens !== 'cleanup') return null;
  const cv = cleanupView(props.doc, props.dismissed ?? noFindings);
  // The unused-index finding's subject is the index (its table may be a partition root); the leading column comes from
  // the catalog, and expression indexes have no leading column to mark.
  const indexes = new Map(props.doc.catalog.indexes.map((i) => [i.id, i]));
  const unusedIndex = new Map<string, Array<{ column: string; name: string }>>();
  for (const [t, fs] of cv.byTable) for (const f of fs) {
    if (f.rule !== 'unused-index') continue;
    const i = indexes.get(f.subject.id); const c = i && !i.expressions ? i.columns[0] : undefined;
    if (c) unusedIndex.set(t, [...(unusedIndex.get(t) ?? []), { column: c, name: i!.name }]);
  }
  return { cv, unusedIndex };
});
/** Per-box cleanup props: the marks go on the rows drawn; indexes led by a folded-away column are named on the fold row. */
const cleanupByNode = computed(() => {
  const c = cleanup.value; const m = meta.value;
  const out = new Map<string, { ghost: boolean; subtitle: string | null; subtitleTitle: string | null; columns: Set<string>; folded: string[] }>();
  if (!c || !m || !scene.value) return out;
  for (const n of scene.value.nodes) {
    const drawn = new Set((m.tables.get(n.id)?.shownColumns ?? []).map((x) => x.name));
    const idx = c.unusedIndex.get(n.id) ?? [];
    const fs = c.cv.byTable.get(n.id) ?? [];
    out.set(n.id, { ghost: c.cv.ghost.has(n.id), subtitle: fs.length ? cleanupSubtitle(props.doc, fs) : null, subtitleTitle: fs[0]?.evidence[0] ?? null,
      columns: new Set(idx.filter((x) => drawn.has(x.column)).map((x) => x.column)), folded: idx.filter((x) => !drawn.has(x.column)).map((x) => x.name) });
  }
  return out;
});

// Hover: a table highlights its edges; an edge highlights itself. Both ends' tables and columns are highlighted.
const hover = ref<{ kind: 'table' | 'edge'; id: string } | null>(null);
function hoverEdge(id: string | null) { hover.value = id ? { kind: 'edge', id } : null; }
// Edge tooltip (spec 9.2), placed next to the pointer within the view and kept inside it.
const root = ref<HTMLElement | null>(null);
const pointer = ref({ x: 0, y: 0 });
function onPointerMove(e: PointerEvent) {
  if (hover.value?.kind !== 'edge' || !root.value) return;
  const r = root.value.getBoundingClientRect();
  pointer.value = { x: e.clientX - r.left, y: e.clientY - r.top };
}
const tooltip = computed(() => {
  const h = hover.value; if (h?.kind !== 'edge') return null;
  const e = scene.value?.edges.find((x) => x.id === h.id); if (!e) return null;
  const w = root.value?.clientWidth ?? 0;
  const x = w && pointer.value.x + 14 + 340 > w ? Math.max(4, pointer.value.x - 14 - 340) : pointer.value.x + 14;
  return { ...edgeTooltip(props.doc, e.meta), x, y: pointer.value.y + 14 };
});
// The chosen path is highlighted like a hover while nothing is hovered, once any of its edges is drawn in this scene.
const pathActive = computed(() => !!state.value.path && !!props.pathEdges?.size && !!scene.value?.edges.some((e) => props.pathEdges!.has(e.id)));
const highlight = computed(() => {
  const s = scene.value; const h = hover.value;
  const edges = new Set<string>(), tbls = new Set<string>(), cols = new Map<string, Set<string>>();
  if (!s) return { edges, tables: tbls, cols };
  if (!h) return pathActive.value ? { edges: props.pathEdges!, tables: props.pathTables!, cols } : { edges, tables: tbls, cols };
  if (h.kind === 'table') tbls.add(h.id);
  const addCols = (t: string, cs: string[] | undefined) => { if (cs?.length) cols.set(t, new Set([...(cols.get(t) ?? []), ...cs])); };
  for (const e of s.edges) {
    if (h.kind === 'edge' ? e.id !== h.id : e.meta.from !== h.id && e.meta.to !== h.id) continue;
    edges.add(e.id); tbls.add(e.meta.from); tbls.add(e.meta.to);
    addCols(e.meta.from, e.meta.rel?.fromColumns); addCols(e.meta.to, e.meta.rel?.toColumns);
  }
  return { edges, tables: tbls, cols };
});
const anyHover = computed(() => hover.value !== null || pathActive.value);
// The scene can change under the pointer (re-layout), leaving a stale hover on a table that is gone.
watch(scene, () => { hover.value = null; });

/**
 * Layout transitions (spec 8.2): when a new layout replaces one that shares tables with it (depth change, hub expansion,
 * fold, hide or filter toggles), tables glide from their old positions to the new ones over ANIMATION_MS, tables new to
 * the view fade in, and the edges, which are routed for the new positions, fade in once the tables have arrived. The
 * first layout appears without animation, and nothing animates when the reader prefers reduced motion.
 */
const transition = shallowRef<{ entering: Set<string> } | null>(null);
const edgeGeneration = ref(0);
let transitionTimer: ReturnType<typeof setTimeout> | null = null;
watch(scene, (s, old) => {
  if (transitionTimer) { clearTimeout(transitionTimer); transitionTimer = null; }
  const before = new Set(old?.nodes.map((n) => n.id) ?? []);
  if (!s || !old || s === old || !s.nodes.some((n) => before.has(n.id)) || prefersReducedMotion()) { transition.value = null; return; }
  transition.value = { entering: new Set(s.nodes.filter((n) => !before.has(n.id)).map((n) => n.id)) };
  edgeGeneration.value++; // remounts the edges so their fade-in replays
  transitionTimer = setTimeout(() => { transition.value = null; transitionTimer = null; }, ANIMATION_MS * 2);
});
onBeforeUnmount(() => { if (transitionTimer) clearTimeout(transitionTimer); });

/**
 * The selection drawn on the canvas: a selected column's row in its box, and a selected relationship's edge. A
 * relationship of a folded partition is drawn as its root's edge (same folded ends and columns, possibly another id).
 */
const selected = computed(() => {
  const s = resolveSelection(props.doc, state.value.sel);
  const column = s?.kind === 'column' ? { table: s.table.id, name: s.column.name } : null;
  let edge: string | null = null;
  if (s?.kind === 'relationship') {
    const r = s.rel; const same = (a: string[] | undefined, b: string[]) => !!a && a.length === b.length && a.every((x, i) => x === b[i]);
    edge = scene.value?.edges.find((e) => e.id === r.id || (e.meta.rel && e.meta.from === r.from && e.meta.to === r.to && same(e.meta.rel.fromColumns, r.fromColumns) && same(e.meta.rel.toColumns, r.toColumns)))?.id ?? null;
  }
  return { column, edge };
});
/** Hub badge: inbound references to the hub that are not drawn in this view. */
const drawnInbound = computed(() => {
  const m = new Map<string, number>();
  for (const e of scene.value?.edges ?? []) if (e.meta.kind === 'fk') m.set(e.meta.to, (m.get(e.meta.to) ?? 0) + 1);
  return m;
});
function hubBadge(id: string): number | undefined {
  // On the focus table the badge would expand to the view already shown; its "+k more" truncation label carries the count.
  if (id === state.value.t) return undefined;
  const total = hubs.value.get(id); if (!total) return undefined;
  const rest = total - (drawnInbound.value.get(id) ?? 0);
  return rest > 0 ? rest : undefined;
}
/** FK edges select their relationship; junction, view, partition and inheritance edges select an involved table. */
function onEdgeSelect(id: string) {
  const e = scene.value?.edges.find((x) => x.id === id); if (!e) return;
  if (e.meta.kind === 'fk') update({ sel: 'rel:' + id });
  else update({ sel: e.meta.kind === 'junction' && e.meta.junction ? e.meta.junction : e.meta.from });
}
function onExpandHub(id: string) { update({ view: 'focus', t: id, d: 1, sel: id }); }
const alone = computed(() => !!scene.value && scene.value.nodes.length === 1 && scene.value.edges.length === 0);
const notices = computed(() => [
  ...(fallback.value ? [{ id: 'fallback', text: 'Layout worker unavailable: showing a grid layout with straight edges.' }] : []),
  ...(alone.value ? [{ id: 'alone', text: 'This table has no relationships to draw.' }] : []),
]);
</script>
<template>
  <div ref="root" class="focus-view" @pointermove="onPointerMove">
    <Canvas ref="canvas" @background-click="update({ sel: null })" @fit-request="refit">
      <template #default="{ lod, isVisible }">
        <g v-if="scene && meta" class="focus-scene" :class="{ busy, animate: !!transition }" :data-busy="busy || undefined">
          <g :key="edgeGeneration" class="edges">
            <EdgePath v-for="e in scene.edges" :key="e.id" :edge="e" :lod="lod" :highlighted="highlight.edges.has(e.id)" :dimmed="anyHover && !highlight.edges.has(e.id) && selected.edge !== e.id" :selected="selected.edge === e.id"
                      @hover="hoverEdge" @select="onEdgeSelect" />
          </g>
          <template v-for="n in scene.nodes" :key="n.id">
            <TableBox v-if="isVisible(n) && tables.get(n.id) && meta.tables.get(n.id)" :class="{ entering: transition?.entering.has(n.id) }" :table="tables.get(n.id)!" :columns="meta.tables.get(n.id)!.shownColumns" :folded-count="meta.tables.get(n.id)!.foldedCount"
              :x="n.x" :y="n.y" :width="n.width" :height="n.height" :hue="clusterHue(doc.analysis.tableCluster[n.id] ?? '', clusterIds)" :lod="lod"
              :selected="state.sel === n.id" :tab-stop="tabStop === n.id" :dimmed="(anyHover && !highlight.tables.has(n.id)) || !!dimmedTables?.has(n.id)" :highlighted-columns="highlight.cols.get(n.id)" :selected-column="selected.column?.table === n.id ? selected.column.name : null"
              :pk-columns="byTable.pk.get(n.id) ?? empty" :fk-columns="byTable.fk.get(n.id) ?? empty" :indexed-columns="byTable.idx.get(n.id) ?? empty" :audit-columns="byTable.audit.get(n.id) ?? empty"
              :ghost="cleanupByNode.get(n.id)?.ghost" :subtitle="cleanupByNode.get(n.id)?.subtitle" :subtitle-title="cleanupByNode.get(n.id)?.subtitleTitle"
              :unused-index-columns="cleanupByNode.get(n.id)?.columns" :unused-index-folded="cleanupByNode.get(n.id)?.folded"
              :hub-badge="hubBadge(n.id)" :truncated="nb?.truncated[n.id]" :show-schema="meta.showSchema"
              @select="update({ sel: $event })" @focus="focus($event)" @select-column="(t: string, c: string) => update({ sel: `${t}.${c}` })"
              @toggle-fold="emit('toggleFold', $event)" @expand-hub="onExpandHub"
              @pointerenter="hover = { kind: 'table', id: n.id }" @pointerleave="hover = null" />
          </template>
        </g>
      </template>
    </Canvas>
    <EdgeTooltip v-if="tooltip" :title="tooltip.title" :lines="tooltip.lines" :x="tooltip.x" :y="tooltip.y" />
    <CanvasNotices :notices="notices" />
    <Minimap v-if="showMinimap && scene" :bounds="scene.bounds" :nodes="scene.nodes" :viewport="visibleRect" @jump="centerOn" />
  </div>
</template>
<style scoped>
.focus-view { position: relative; width: 100%; height: 100%; min-height: 0; }
.focus-scene { transition: opacity 120ms; }
.focus-scene.busy { opacity: 0.6; }
/* Layout transitions: ANIMATION_MS (250 ms) for the tables; the edges fade in as the tables arrive. */
.focus-scene.animate :deep(.table) { transition: transform 250ms cubic-bezier(0.2, 0.7, 0.2, 1); }
.focus-scene.animate :deep(.table.entering) { animation: node-in 250ms ease-out both; }
.focus-scene.animate .edges { animation: edges-in 180ms ease-out 200ms both; }
@keyframes node-in { from { opacity: 0; } to { opacity: 1; } }
@keyframes edges-in { from { opacity: 0; } to { opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  .focus-scene.animate :deep(.table), .focus-scene.animate :deep(.table.entering), .focus-scene.animate .edges { transition: none; animation: none; }
}
</style>
