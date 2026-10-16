<script lang="ts">
import type { SchemaDocument as Doc } from '@flowerd/core/browser';
import type { MapScene as Scene } from '~/utils/mapLayout';
import type { Transform } from '~/utils/viewport';
import { mapSceneKey } from '~/utils/mapSceneCache';
// Module scope, shared across mounts: the map layout depends only on the document, so returning from a focus view
// reuses the last one (and the transform the reader left it at) instead of re-laying out and re-framing. Keyed like the
// session cache (fingerprint, layout inputs and layout version) when the document has a fingerprint, else by the
// document object itself.
interface MapCacheEntry { scene: Scene; fallback: boolean; transform?: Transform }
let byKey: { key: string; entry: MapCacheEntry } | null = null;
let byDocument = new WeakMap<Doc, MapCacheEntry>();
function cachedMap(d: Doc): MapCacheEntry | undefined {
  const key = mapSceneKey(d);
  return key ? (byKey?.key === key ? byKey.entry : undefined) : byDocument.get(d);
}
function storeMap(d: Doc, entry: MapCacheEntry): void {
  const key = mapSceneKey(d);
  if (key) byKey = { key, entry }; else byDocument.set(d, entry);
}
/** Test hook: forget every cached map layout. */
export function resetMapCache(): void { byKey = null; byDocument = new WeakMap(); }
declare global { interface Window { __flowerdMapLayoutMs?: number } }
</script>
<script setup lang="ts">
import type { SchemaDocument } from '@flowerd/core/browser';
import { buildMapGraph, applyMapLayout, layoutMap, fitLabel, hubClusters, type MapScene, type MapCluster, CLUSTER_HEADER, TILE_W, TILE_H } from '~/utils/mapLayout';
import { clusterHue } from '~/utils/palette';
import { clusterLabel } from '~/utils/clusterName';
import { gridLayout } from '~/utils/layoutClient';
import type { Rect } from '~/utils/viewport';
import { clusterNavId, type NavNode, type NavScene, type NavigableViewExpose } from '~/utils/spatialNav';
import { intersects } from '~/utils/viewport';
import { placeOverviewLabels, quantiseScale, estimateWidth, type LabelInput, type PlacedLabel, type Measure } from '~/utils/overviewLabels';
import { readMapScene, writeMapScene } from '~/utils/mapSceneCache';
import { mapCounts, type StatusCounts } from '~/utils/statusCounts';
import { cleanupView, clusterBand, scoreBand, type ScoreBand } from '~/utils/cleanupLens';

const props = defineProps<{ doc: SchemaDocument; hidden?: Set<string>; dimmedTables?: Set<string>; clusterNames?: Record<string, string>; lens?: 'structure' | 'cleanup'; dismissed?: Set<string> }>();
const nameOf = (c: MapCluster) => clusterLabel(c, props.clusterNames);
const { state, update, focus } = useViewState();
const scene = shallowRef<MapScene | null>(null);
const fallback = ref(false);
const canvas = ref<{ fit: (b: MapScene['bounds'], animate?: boolean) => void; centerOn: (x: number, y: number, animate?: boolean) => Promise<void>; transform: Transform; visibleRect: Rect } | null>(null);
// Hues are resolved once per document: the template reads them for every tile on every pan frame.
const hues = computed(() => { const ids = props.doc.analysis.clusters.map((c) => c.id); return new Map(ids.map((id) => [id, clusterHue(id, ids)])); });
const hue = (id: string) => hues.value.get(id) ?? 'var(--c0)';
let entry: MapCacheEntry | null = null;
const hubs = computed(() => new Set(props.doc.analysis.hubs.map((h) => h.table)));
const junctions = computed(() => new Set(props.doc.analysis.junctions.map((j) => j.table)));
// The cleanup lens is styling over the cached scene: nothing here feeds the layout or the scene cache key. Computed once
// per document, lens or dismissed-set change, so a pan frame only does map lookups.
const noFindings = new Set<string>();
interface TileCleanup { band: ScoreBand; ghost: boolean; noStats: boolean; findings: number }
const cleanup = computed<Map<string, TileCleanup> | null>(() => {
  if (props.lens !== 'cleanup') return null;
  const cv = cleanupView(props.doc, props.dismissed ?? noFindings);
  const withStats = !!props.doc.stats;
  const out = new Map<string, TileCleanup>();
  for (const c of scene.value?.clusters ?? []) for (const t of c.tiles) {
    out.set(t.id, { band: scoreBand(cv.score.get(t.id) ?? 0), ghost: cv.ghost.has(t.id), findings: cv.byTable.get(t.id)?.length ?? 0,
      // Plain views have no usage counters in Postgres, so a missing entry for one is not a coverage gap.
      noStats: withStats && !cv.hasStats.has(t.id) && t.kind !== 'view' });
  }
  return out;
});
/** Drawn tables with at least one finding, per cluster, under the cleanup lens. */
const findingCounts = computed<Map<string, number> | null>(() => {
  const cl = cleanup.value; if (!cl) return null;
  return new Map((scene.value?.clusters ?? []).map((c) => [c.id, c.tiles.filter((t) => !hiddenSet.value.has(t.id) && (cl.get(t.id)?.findings ?? 0) > 0).length]));
});
const findingsText = (n: number) => ` · ${n} with findings`;
const hubText = (id: string) => ` · linked to ${degree.value.get(id)} clusters`;
const multiSchema = computed(() => new Set(props.doc.analysis.clusters.map((c) => c.schema)).size > 1);

watch(() => props.doc, async (d) => {
  let hit = cachedMap(d);
  const restore = hit?.transform && !state.value.c ? hit.transform : null;
  // A reload in the same tab reuses the scene computed before it (sessionStorage), skipping both ELK passes.
  if (!hit) {
    const stored = readMapScene(d);
    if (stored) { hit = { scene: stored, fallback: false }; storeMap(d, hit); window.__flowerdMapLayoutMs = 0; }
  }
  if (!hit) {
    const fingerprint = d.catalog.database.fingerprint ?? '';
    const { graph, tiles } = buildMapGraph(d);
    // The client already falls back to a grid on worker errors; this also covers a rejection or a throw creating it.
    let r: Awaited<ReturnType<typeof layoutMap>>;
    try { r = await layoutMap(graph, useLayoutClient(), `map|${fingerprint}`); }
    catch (e) { console.warn('map layout failed; using grid fallback', e); r = { graph: gridLayout(graph), ms: 0, fallback: true }; }
    if (d !== props.doc) return; // superseded by a newer document
    hit = { scene: applyMapLayout(r.graph, tiles, d), fallback: r.fallback };
    storeMap(d, hit);
    if (!r.fallback) writeMapScene(d, hit.scene); // a grid fallback is not worth keeping past this load
    window.__flowerdMapLayoutMs = r.ms;
  }
  entry = hit; scene.value = hit.scene; fallback.value = hit.fallback;
  await nextTick();
  if (restore && canvas.value) canvas.value.transform = { ...restore };
  else frame(false);
}, { immediate: true });
// Keep the reader's view for the next visit to the map (a focus round trip remounts this component).
onBeforeUnmount(() => { if (entry && canvas.value) entry.transform = { ...canvas.value.transform }; });
watch(() => state.value.c, () => frame(true));
function frame(animate: boolean) {
  const s = scene.value; if (!s) return;
  const c = s.clusters.find((x) => x.id === state.value.c);
  canvas.value?.fit(c ?? s.bounds, animate);
}
// A background double-click shows the whole map; when a cluster is framed, clearing `c` re-fits through the watcher.
function refit() { if (state.value.c) update({ c: null }); else frame(true); }

// Audit relationships are left out of ribbon weights when audit edges are off; a ribbon of only audit links disappears.
const ribbons = computed(() => (scene.value?.ribbons ?? []).map((r) => ({ ...r, shown: state.value.audit ? r.count : r.count - r.auditCount })).filter((r) => r.shown > 0));
const maxCount = computed(() => Math.max(1, ...ribbons.value.map((r) => r.shown)));
// Screen-pixel widths (non-scaling stroke), thinned when zoomed far out so ribbons do not outweigh the clusters.
const ribbonWidth = (n: number, k: number) => (1.5 + 6 * Math.sqrt(n / maxCount.value)) * Math.min(1, Math.max(0.35, k / 0.2));
// Ribbons to hub clusters (linked to much of the map) are drawn faintly so the remaining structure stays visible;
// hovering or framing a hub draws its ribbons in full.
// From the unfiltered ribbons, so toggling audit edges does not change which ribbons are faint.
const hubIds = computed(() => hubClusters(scene.value?.ribbons ?? [], scene.value?.clusters.length ?? 0));
const degree = computed(() => { const m = new Map<string, number>(); for (const r of scene.value?.ribbons ?? []) { m.set(r.from, (m.get(r.from) ?? 0) + 1); m.set(r.to, (m.get(r.to) ?? 0) + 1); } return m; });
const viaHub = (r: { from: string; to: string }) => (hubIds.value.has(r.from) || hubIds.value.has(r.to)) && !(state.value.c && (r.from === state.value.c || r.to === state.value.c));

// Hovering a cluster highlights its ribbons and the clusters at their other ends.
const hoverCluster = ref<string | null>(null);
const linked = computed(() => {
  const h = hoverCluster.value; const s = new Set<string>(); if (!h) return s;
  s.add(h); for (const r of ribbons.value) { if (r.from === h) s.add(r.to); if (r.to === h) s.add(r.from); }
  return s;
});

/** Tables drawn in a cluster: its tiles less the hidden ones. Header counts use this. */
function drawnCount(c: MapCluster): number { let n = 0; for (const t of c.tiles) if (!hiddenSet.value.has(t.id)) n++; return n; }
function headerFor(c: MapCluster): { schema: string; name: string } {
  const label = nameOf(c);
  const showSchema = multiSchema.value && label !== c.schema;
  const flagged = findingCounts.value?.get(c.id) ?? 0;
  // The name gives way to everything drawn after it: the table count, the findings count and the hub suffix.
  const suffix = (flagged ? findingsText(flagged).length : 0) + (hubIds.value.has(c.id) ? hubText(c.id).length : 0);
  const room = Math.floor((c.width - 28) / 7.4) - String(drawnCount(c)).length - 3 - suffix;
  const schema = showSchema ? `${c.schema} / ` : '';
  return { schema, name: fitLabel(label, Math.max(6, room - schema.length)) };
}
/** Cluster header labels, computed once per scene rather than twice per cluster per render. */
const headers = computed(() => new Map((scene.value?.clusters ?? []).map((c) => [c.id, headerFor(c)])));
const empty = computed(() => !!scene.value && !scene.value.clusters.some((c) => drawnCount(c) > 0));
const notices = computed(() => [
  ...(fallback.value ? [{ id: 'fallback', text: 'Layout worker unavailable: clusters are shown on a grid.' }] : []),
  ...(empty.value ? [{ id: 'empty', text: 'This database has no tables in the extracted schemas.' }] : []),
]);
/** Label text widths, measured with a canvas in the label font when one is available, else estimated. */
let measureCtx: CanvasRenderingContext2D | null | undefined;
const widths = new Map<string, number>();
const measure: Measure = (text, px) => {
  const key = `${px}|${text}`; const hit = widths.get(key); if (hit !== undefined) return hit;
  if (measureCtx === undefined) { try { measureCtx = document.createElement('canvas').getContext('2d'); } catch { measureCtx = null; } }
  let w = estimateWidth(text, px);
  if (measureCtx) { measureCtx.font = `650 ${px}px 'Inter Variable', system-ui, sans-serif`; w = measureCtx.measureText(text).width || w; }
  widths.set(key, w); return w;
};
/** Zoomed-out cluster labels with collision handling (see placeOverviewLabels), placed once per scale. */
const labelInputs = computed<LabelInput[]>(() => (scene.value?.clusters ?? []).filter((c) => drawnCount(c) > 0).map((c) => {
  const name = nameOf(c);
  return { id: c.id, x: c.x, y: c.y, width: c.width, height: c.height, name, schema: multiSchema.value && name !== c.schema ? c.schema : null, priority: drawnCount(c) };
}));
let placedFor: { k: number; inputs: LabelInput[]; labels: Map<string, PlacedLabel> } | null = null;
function overviewLabel(c: MapCluster, k: number): PlacedLabel | undefined {
  const inputs = labelInputs.value; const kq = quantiseScale(k);
  if (!placedFor || placedFor.k !== kq || placedFor.inputs !== inputs) placedFor = { k: kq, inputs, labels: new Map(placeOverviewLabels(inputs, kq, measure).map((l) => [l.id, l])) };
  return placedFor.labels.get(c.id);
}
/**
 * Under the cleanup lens, zoomed out (where tiles are too small to show their shading), each overview label sits on a
 * chip tinted by the cluster's share of drawn tables with findings, with a pill giving that count. The chip and pill
 * are drawn around the label as placed, so label placement is the same under both lenses.
 */
interface Chip { band: ScoreBand; x: number; y: number; width: number; height: number; rx: number; pill: { x: number; y: number; width: number; height: number; text: string; px: number } | null }
const clusterSignal = computed<Map<string, { band: ScoreBand; count: number }> | null>(() => {
  const fc = findingCounts.value; if (!fc) return null;
  return new Map((scene.value?.clusters ?? []).map((c) => { const n = fc.get(c.id) ?? 0; const d = drawnCount(c); return [c.id, { band: clusterBand(d ? n / d : 0), count: n }]; }));
});
let chipsFor: { k: number; labels: Map<string, PlacedLabel>; signal: Map<string, { band: ScoreBand; count: number }>; chips: Map<string, Chip | null> } | null = null;
function overviewChip(c: MapCluster, k: number): Chip | null {
  const signal = clusterSignal.value; const l = overviewLabel(c, k); if (!signal || !l || !placedFor) return null;
  if (!chipsFor || chipsFor.k !== k || chipsFor.labels !== placedFor.labels || chipsFor.signal !== signal) chipsFor = { k, labels: placedFor.labels, signal, chips: new Map() };
  const hit = chipsFor.chips.get(c.id); if (hit !== undefined) return hit;
  const sig = signal.get(c.id); let chip: Chip | null = null;
  if (sig && sig.count > 0) {
    // World units at a constant screen size, matching the label's font (l.px screen pixels, so l.px / k in the world).
    const f = l.px / k; const cx = c.x + c.width / 2; const cy = c.y + c.height / 2;
    const lineW = Math.max(measure(l.name, l.px), l.schema ? measure(l.schema, l.px * 0.85) : 0) / k;
    // Glyph extents from the label's baselines: one line at cy + 0.35em, or the schema line at cy - 0.17em over the name at cy + 0.93em.
    const top = l.schema ? cy - 0.81 * f : cy - 0.42 * f; const bottom = l.schema ? cy + 1.18 * f : cy + 0.6 * f;
    const padX = 0.45 * f, padY = 0.22 * f;
    const x = cx - lineW / 2 - padX, y = top - padY, width = lineW + 2 * padX, height = bottom - top + 2 * padY;
    const text = String(sig.count); const pf = 0.75 * f; const ph = 1.4 * pf; const pw = Math.max(ph, measure(text, l.px * 0.75) / k + 0.9 * pf);
    chip = { band: sig.band, x, y, width, height, rx: 0.3 * f, pill: { x: x + width - pw / 2, y: y - ph / 2, width: pw, height: ph, text, px: pf } };
  }
  chipsFor.chips.set(c.id, chip); return chip;
}
const noTables = new Set<string>();
const hiddenSet = computed(() => props.hidden ?? noTables);
const dimmedSet = computed(() => props.dimmedTables ?? noTables);
/**
 * What keyboard navigation moves among: cluster headers (kind 'cluster') and drawn tiles, of the framed cluster only when
 * one is framed, else of the whole map; as world rectangles (tile offsets are relative to their cluster).
 */
const navScene = computed<NavScene | null>(() => {
  const s = scene.value; if (!s) return null;
  const framed = s.clusters.find((c) => c.id === state.value.c);
  const nodes: NavNode[] = [];
  for (const c of framed ? [framed] : s.clusters) {
    nodes.push({ id: clusterNavId(c.id), kind: 'cluster', x: c.x, y: c.y, width: c.width, height: CLUSTER_HEADER });
    for (const t of c.tiles) if (!hiddenSet.value.has(t.id)) nodes.push({ id: t.id, kind: 'table', x: c.x + t.x, y: c.y + t.y, width: TILE_W, height: TILE_H });
  }
  return { bounds: s.bounds, nodes };
});
const visibleRect = computed<Rect>(() => canvas.value?.visibleRect ?? { x: 0, y: 0, width: 0, height: 0 });
const contains = (outer: Rect, inner: Rect) => outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height;
// The minimap is only useful when part of the map is out of view.
const showMinimap = computed(() => !!scene.value && scene.value.clusters.length > 0 && visibleRect.value.width > 0 && !contains(visibleRect.value, scene.value.bounds));
const centerOn = (x: number, y: number, animate = true): Promise<void> => canvas.value?.centerOn(x, y, animate) ?? Promise.resolve();
const counts = computed<StatusCounts | null>(() => (scene.value ? mapCounts(props.doc, hiddenSet.value, state.value.audit) : null));
function tableRect(id: string): Rect | null {
  for (const c of scene.value?.clusters ?? []) {
    const t = c.tiles.find((x) => x.id === id);
    if (t) return hiddenSet.value.has(id) ? null : { x: c.x + t.x, y: c.y + t.y, width: TILE_W, height: TILE_H };
  }
  return null;
}
defineExpose({ navScene, fit: refit, centerOn, visibleRect, counts, tableRect } satisfies NavigableViewExpose);
/**
 * The whole map is one tab stop (Tab moves past it to the inspector; arrows move within it): the selected tile if it is
 * drawn, else the map item (header or tile) last focused, else the first cluster header in reading order. Only items in
 * rendered clusters (those in view) qualify, so the stop always exists in the DOM.
 */
const lastFocused = ref<string | null>(null);
function onItemFocus(id: string) { if (lastFocused.value !== id) lastFocused.value = id; }
const tabStop = computed<string | null>(() => {
  const s = scene.value; if (!s) return null;
  const view = visibleRect.value; const rendered = s.clusters.filter((c) => view.width > 0 && intersects(view, c));
  const tileIn = (id: string | null) => !!id && !hiddenSet.value.has(id) && rendered.some((c) => c.tiles.some((t) => t.id === id));
  const headerIn = (id: string | null) => !!id && rendered.some((c) => clusterNavId(c.id) === id);
  const sel = state.value.sel; const last = lastFocused.value;
  if (tileIn(sel)) return sel;
  if (tileIn(last) || headerIn(last)) return last;
  const first = [...rendered].sort((p, q) => p.y - q.y || p.x - q.x)[0];
  return first ? clusterNavId(first.id) : null;
});
const ribbonTitle = (r: { from: string; to: string; shown: number; auditCount: number }) =>
  `${r.from} ↔ ${r.to}: ${r.shown} foreign key${r.shown === 1 ? '' : 's'}${state.value.audit && r.auditCount ? ` (${r.auditCount} audit)` : ''}`;
</script>
<template>
  <div class="map-view">
    <Canvas ref="canvas" @background-click="update({ sel: null, c: null })" @fit-request="refit">
      <template #default="{ lod, k, isVisible }">
        <g v-if="scene" class="map" :class="{ hovering: !!hoverCluster }">
          <!-- Tables without usage statistics in a stats-bearing document: neutral with a hatch, never drawn as clean. -->
          <defs v-if="cleanup">
            <pattern id="no-stats-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect class="hatch-bg" width="6" height="6" /><line class="hatch-line" x1="0" y1="0" x2="0" y2="6" />
            </pattern>
          </defs>
          <g class="ribbons">
            <line v-for="r in ribbons" :key="`${r.from}|${r.to}`" class="ribbon" :class="{ lit: hoverCluster && (r.from === hoverCluster || r.to === hoverCluster), 'via-hub': viaHub(r) }"
                  :x1="r.x1" :y1="r.y1" :x2="r.x2" :y2="r.y2" :style="{ strokeWidth: ribbonWidth(r.shown, k) }" :data-ribbon="`${r.from}|${r.to}`"><title>{{ ribbonTitle(r) }}</title></line>
          </g>
          <template v-for="c in scene.clusters" :key="c.id">
            <g v-if="isVisible(c)" class="cluster" :class="{ framed: state.c === c.id, dimmed: hoverCluster && !linked.has(c.id) }" :transform="`translate(${c.x} ${c.y})`" :data-cluster="c.id"
               @pointerenter="hoverCluster = c.id" @pointerleave="hoverCluster = null">
              <rect class="box" :width="c.width" :height="c.height" rx="10" :style="{ stroke: hue(c.id) }" />
              <g class="header" data-cluster-header :tabindex="tabStop === clusterNavId(c.id) ? 0 : -1" role="button" :aria-label="`Cluster ${c.id}, ${drawnCount(c)} tables${findingCounts?.get(c.id) ? `, ${findingCounts.get(c.id)} with findings` : ''}: frame it`" :data-findings="findingCounts?.get(c.id)"
                 @click.stop="update({ c: c.id, sel: null })" @keydown.enter.prevent.stop="update({ c: c.id, sel: null })" @keydown.space.prevent.stop="update({ c: c.id, sel: null })" @focusin="onItemFocus(clusterNavId(c.id))">
                <title>{{ c.id }} · {{ drawnCount(c) }} tables{{ hubIds.has(c.id) ? ` · linked to ${degree.get(c.id)} clusters` : '' }}{{ findingCounts?.get(c.id) ? findingsText(findingCounts.get(c.id)!) : '' }}</title>
                <path class="band" :d="`M0 10 a10 10 0 0 1 10 -10 H${c.width - 10} a10 10 0 0 1 10 10 V${CLUSTER_HEADER} H0 Z`" :style="{ fill: hue(c.id) }" />
                <text v-if="lod === 'full'" x="14" y="20"><tspan class="schema">{{ headers.get(c.id)?.schema }}</tspan>{{ headers.get(c.id)?.name }} <tspan class="count">{{ drawnCount(c) }}</tspan><tspan v-if="findingCounts?.get(c.id)" class="count findings">{{ findingsText(findingCounts.get(c.id)!) }}</tspan><tspan v-if="hubIds.has(c.id)" class="count">{{ hubText(c.id) }}</tspan></text>
              </g>
              <template v-for="t in c.tiles" :key="t.id">
                <ClusterTile v-if="!hiddenSet.has(t.id)" :tile="t" :lod="lod === 'full' ? 'full' : 'blocks'" :hue="hue(c.id)" :selected="state.sel === t.id"
                             :hub="hubs.has(t.id)" :junction="junctions.has(t.id)" :dimmed="dimmedSet.has(t.id)" :tab-stop="tabStop === t.id" :cleanup="cleanup?.get(t.id)"
                             @select="update({ sel: $event })" @focus="focus($event)" @focusin="onItemFocus(t.id)" />
              </template>
            </g>
          </template>
          <!-- Zoomed out, tile text is too small to read: cluster names are drawn at a constant screen size instead, at
               every zoom below the full level (a large map opens below 15%, and must still be readable there). -->
          <g v-if="lod !== 'full'" class="overview" aria-hidden="true">
            <template v-for="c in scene.clusters" :key="c.id">
              <template v-if="isVisible(c) && overviewLabel(c, k)">
                <rect v-if="overviewChip(c, k)" class="chip" :class="[`band-${overviewChip(c, k)!.band}`, { dimmed: hoverCluster && !linked.has(c.id) }]" :data-overview-chip="c.id"
                      :x="overviewChip(c, k)!.x" :y="overviewChip(c, k)!.y" :width="overviewChip(c, k)!.width" :height="overviewChip(c, k)!.height" :rx="overviewChip(c, k)!.rx" />
                <text :class="{ dimmed: hoverCluster && !linked.has(c.id), 'on-chip': !!overviewChip(c, k) }" :x="c.x + c.width / 2" :y="c.y + c.height / 2" text-anchor="middle" :style="{ fontSize: `${overviewLabel(c, k)!.px / k}px` }" :data-overview-label="c.id">
                  <tspan v-if="overviewLabel(c, k)!.schema" class="schema" :x="c.x + c.width / 2" dy="-0.2em" style="font-size: 0.85em">{{ overviewLabel(c, k)!.schema }}</tspan>
                  <tspan :x="c.x + c.width / 2" :dy="overviewLabel(c, k)!.schema ? '1.1em' : '0.35em'">{{ overviewLabel(c, k)!.name }}</tspan>
                </text>
              </template>
            </template>
            <!-- Count pills after every chip and label, so a neighbouring chip never covers one. -->
            <template v-for="c in scene.clusters" :key="`pill-${c.id}`">
              <template v-if="isVisible(c) && overviewLabel(c, k)">
                <g v-if="overviewChip(c, k)?.pill" class="pill" :class="{ dimmed: hoverCluster && !linked.has(c.id) }" :data-overview-pill="c.id">
                  <rect :x="overviewChip(c, k)!.pill!.x - overviewChip(c, k)!.pill!.width / 2" :y="overviewChip(c, k)!.pill!.y" :width="overviewChip(c, k)!.pill!.width" :height="overviewChip(c, k)!.pill!.height" :rx="overviewChip(c, k)!.pill!.height / 2" />
                  <text :x="overviewChip(c, k)!.pill!.x" :y="overviewChip(c, k)!.pill!.y + overviewChip(c, k)!.pill!.height / 2" dy="0.35em" text-anchor="middle" :style="{ fontSize: `${overviewChip(c, k)!.pill!.px}px` }">{{ overviewChip(c, k)!.pill!.text }}</text>
                </g>
              </template>
            </template>
          </g>
        </g>
      </template>
    </Canvas>
    <CanvasNotices :notices="notices" />
    <Minimap v-if="showMinimap && scene" :bounds="scene.bounds" :nodes="scene.clusters" :viewport="visibleRect" @jump="centerOn" />
  </div>
</template>
<style scoped>
.map-view { position: relative; width: 100%; height: 100%; min-height: 0; }
.ribbon { stroke: var(--edge-faded); stroke-linecap: round; vector-effect: non-scaling-stroke; opacity: 0.85; transition: opacity 120ms; }
.ribbon.via-hub { opacity: 0.14; }
.map.hovering .ribbon { opacity: 0.12; }
.map.hovering .ribbon.lit { stroke: var(--accent); opacity: 0.9; }
.cluster { transition: opacity 120ms; }
.cluster.dimmed { opacity: 0.4; }
.cluster .box { fill: var(--surface); stroke-width: 1.5; vector-effect: non-scaling-stroke; stroke-opacity: 0.7; }
.cluster.framed .box { stroke-width: 3; stroke-opacity: 1; }
.header { cursor: pointer; }
.header .band { fill-opacity: 0.16; }
.header:hover .band, .header:focus-visible .band { fill-opacity: 0.28; }
.header:focus { outline: none; }
.header:focus-visible .band { stroke: var(--accent); stroke-width: 2; vector-effect: non-scaling-stroke; }
.header text { font-weight: 600; font-size: 13px; fill: var(--text); }
.header .schema { font-weight: 400; fill: var(--text-muted); }
.header .count { font-weight: 400; fill: var(--text-muted); font-variant-numeric: tabular-nums; }
.overview text { font-weight: 650; fill: var(--text); paint-order: stroke; stroke: var(--bg); stroke-width: 0.3em; stroke-linejoin: round; pointer-events: none; transition: opacity 120ms; }
.overview .schema { font-weight: 400; fill: var(--text-muted); }
.overview text.dimmed { opacity: 0.3; }
/* Cleanup-lens chips: --text keeps 4.5:1 on every band, so the label drops its halo and the schema line its muted colour. */
.overview .chip { stroke: var(--border); stroke-width: 1; vector-effect: non-scaling-stroke; transition: opacity 120ms; }
.overview .chip.band-1 { fill: var(--cleanup-1); } .overview .chip.band-2 { fill: var(--cleanup-2); }
.overview .chip.band-3 { fill: var(--cleanup-3); } .overview .chip.band-4 { fill: var(--cleanup-4); }
.overview text.on-chip { stroke: none; } .overview text.on-chip .schema { fill: var(--text); }
.overview .pill rect { fill: var(--text); }
.overview .pill text { fill: var(--bg); stroke: none; font-variant-numeric: tabular-nums; }
.overview .chip.dimmed, .overview .pill.dimmed { opacity: 0.3; }
.hatch-bg { fill: var(--surface); }
.hatch-line { stroke: var(--border); stroke-width: 2; }
</style>
