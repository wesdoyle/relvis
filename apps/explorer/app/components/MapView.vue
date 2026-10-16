<script lang="ts">
import type { MapScene as Scene } from '~/utils/mapLayout';
// Module scope, shared across mounts: the map layout depends only on the document, so returning from a focus view
// reuses the last one instead of re-laying out.
let cached: { fingerprint: string; scene: Scene; fallback: boolean } | null = null;
declare global { interface Window { __flowerdMapLayoutMs?: number } }
</script>
<script setup lang="ts">
import type { SchemaDocument } from '@flowerd/core/browser';
import { buildMapGraph, applyMapLayout, layoutMap, fitLabel, hubClusters, type MapScene, type MapCluster, CLUSTER_HEADER } from '~/utils/mapLayout';
import { clusterHue } from '~/utils/palette';
import { gridLayout } from '~/utils/layoutClient';

const props = defineProps<{ doc: SchemaDocument }>();
const { state, update, focus } = useViewState();
const scene = shallowRef<MapScene | null>(null);
const fallback = ref(false);
const canvas = ref<{ fit: (b: MapScene['bounds'], animate?: boolean) => void } | null>(null);
const clusterIds = computed(() => props.doc.analysis.clusters.map((c) => c.id));
const hue = (id: string) => clusterHue(id, clusterIds.value);
const hubs = computed(() => new Set(props.doc.analysis.hubs.map((h) => h.table)));
const junctions = computed(() => new Set(props.doc.analysis.junctions.map((j) => j.table)));
const multiSchema = computed(() => new Set(props.doc.analysis.clusters.map((c) => c.schema)).size > 1);

watch(() => props.doc, async (d) => {
  const fingerprint = d.catalog.database.fingerprint ?? '';
  let hit = cached?.fingerprint === fingerprint ? cached : null;
  if (!hit) {
    const { graph, tiles } = buildMapGraph(d);
    // The client already falls back to a grid on worker errors; this also covers a rejection or a throw creating it.
    let r: Awaited<ReturnType<typeof layoutMap>>;
    try { r = await layoutMap(graph, useLayoutClient(), `map|${fingerprint}`); }
    catch (e) { console.warn('map layout failed; using grid fallback', e); r = { graph: gridLayout(graph), ms: 0, fallback: true }; }
    if (d !== props.doc) return; // superseded by a newer document
    hit = cached = { fingerprint, scene: applyMapLayout(r.graph, tiles, d), fallback: r.fallback };
    window.__flowerdMapLayoutMs = r.ms;
  }
  scene.value = hit.scene; fallback.value = hit.fallback;
  await nextTick(); frame(false);
}, { immediate: true });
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

function header(c: MapCluster): { schema: string; name: string } {
  const showSchema = multiSchema.value && c.name !== c.schema;
  const room = Math.floor((c.width - 28) / 7.4) - String(c.tiles.length).length - 3;
  const schema = showSchema ? `${c.schema} / ` : '';
  return { schema, name: fitLabel(c.name, Math.max(6, room - schema.length)) };
}
/**
 * Screen font size for a zoomed-out cluster label: 13px, shrunk so the label spans at most a little over twice the
 * cluster's on-screen width (neighbouring labels then do not collide), and omitted below 9px.
 */
function overviewPx(c: MapCluster, k: number): number {
  const chars = Math.max(c.name.length, multiSchema.value ? c.schema.length * 0.85 : 0);
  const px = Math.min(13, (2.2 * c.width * k) / (0.6 * chars));
  return px >= 9 ? px : 0;
}
const ribbonTitle = (r: { from: string; to: string; shown: number; auditCount: number }) =>
  `${r.from} ↔ ${r.to}: ${r.shown} foreign key${r.shown === 1 ? '' : 's'}${state.value.audit && r.auditCount ? ` (${r.auditCount} audit)` : ''}`;
</script>
<template>
  <div class="map-view">
    <Canvas ref="canvas" @background-click="update({ sel: null, c: null })" @fit-request="refit">
      <template #default="{ lod, k, isVisible }">
        <g v-if="scene" class="map" :class="{ hovering: !!hoverCluster }">
          <g class="ribbons">
            <line v-for="r in ribbons" :key="`${r.from}|${r.to}`" class="ribbon" :class="{ lit: hoverCluster && (r.from === hoverCluster || r.to === hoverCluster), 'via-hub': viaHub(r) }"
                  :x1="r.x1" :y1="r.y1" :x2="r.x2" :y2="r.y2" :style="{ strokeWidth: ribbonWidth(r.shown, k) }" :data-ribbon="`${r.from}|${r.to}`"><title>{{ ribbonTitle(r) }}</title></line>
          </g>
          <template v-for="c in scene.clusters" :key="c.id">
            <g v-if="isVisible(c)" class="cluster" :class="{ framed: state.c === c.id, dimmed: hoverCluster && !linked.has(c.id) }" :transform="`translate(${c.x} ${c.y})`" :data-cluster="c.id"
               @pointerenter="hoverCluster = c.id" @pointerleave="hoverCluster = null">
              <rect class="box" :width="c.width" :height="c.height" rx="10" :style="{ stroke: hue(c.id) }" />
              <g class="header" data-cluster-header @click.stop="update({ c: c.id, sel: null })">
                <title>{{ c.id }} · {{ c.tiles.length }} tables{{ hubIds.has(c.id) ? ` · linked to ${degree.get(c.id)} clusters` : '' }}</title>
                <path class="band" :d="`M0 10 a10 10 0 0 1 10 -10 H${c.width - 10} a10 10 0 0 1 10 10 V${CLUSTER_HEADER} H0 Z`" :style="{ fill: hue(c.id) }" />
                <text v-if="lod === 'full'" x="14" y="20"><tspan class="schema">{{ header(c).schema }}</tspan>{{ header(c).name }} <tspan class="count">{{ c.tiles.length }}</tspan><tspan v-if="hubIds.has(c.id)" class="count"> · linked to {{ degree.get(c.id) }} clusters</tspan></text>
              </g>
              <ClusterTile v-for="t in c.tiles" :key="t.id" :tile="{ ...t, x: t.x - c.x, y: t.y - c.y }" :lod="lod === 'full' ? 'full' : 'blocks'" :hue="hue(c.id)" :selected="state.sel === t.id"
                           :hub="hubs.has(t.id)" :junction="junctions.has(t.id)" @select="update({ sel: $event })" @focus="focus($event)" />
            </g>
          </template>
          <!-- Zoomed out, tile text is too small to read: cluster names are drawn at a constant screen size instead. -->
          <g v-if="lod === 'names'" class="overview" aria-hidden="true">
            <template v-for="c in scene.clusters" :key="c.id">
              <text v-if="isVisible(c) && overviewPx(c, k)" :class="{ dimmed: hoverCluster && !linked.has(c.id) }" :x="c.x + c.width / 2" :y="c.y + c.height / 2" text-anchor="middle" :style="{ fontSize: `${overviewPx(c, k) / k}px` }">
                <tspan v-if="multiSchema && c.name !== c.schema" class="schema" :x="c.x + c.width / 2" dy="-0.2em" style="font-size: 0.85em">{{ c.schema }}</tspan>
                <tspan :x="c.x + c.width / 2" :dy="multiSchema && c.name !== c.schema ? '1.1em' : '0.35em'">{{ c.name }}</tspan>
              </text>
            </template>
          </g>
        </g>
      </template>
    </Canvas>
    <div class="notices" aria-live="polite">
      <p v-if="fallback" class="notice" data-notice="fallback">Layout worker unavailable: clusters are shown on a grid.</p>
    </div>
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
.header:hover .band { fill-opacity: 0.28; }
.header text { font-weight: 600; font-size: 13px; fill: var(--text); }
.header .schema { font-weight: 400; fill: var(--text-muted); }
.header .count { font-weight: 400; fill: var(--text-muted); font-variant-numeric: tabular-nums; }
.overview text { font-weight: 650; fill: var(--text); paint-order: stroke; stroke: var(--bg); stroke-width: 0.3em; stroke-linejoin: round; pointer-events: none; transition: opacity 120ms; }
.overview .schema { font-weight: 400; fill: var(--text-muted); }
.overview text.dimmed { opacity: 0.3; }
.notices { position: absolute; left: 12px; top: 12px; display: flex; flex-direction: column; gap: 6px; pointer-events: none; }
.notice { margin: 0; padding: 6px 10px; font-size: 12px; color: var(--text-muted); background: var(--surface); border: 1px solid var(--border); border-radius: 6px; }
</style>
