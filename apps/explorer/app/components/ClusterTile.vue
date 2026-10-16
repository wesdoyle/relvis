<script setup lang="ts">
import { TILE_W, TILE_H, TILE_LABEL_CHARS, fitLabel, type MapTile } from '~/utils/mapLayout';
import { KIND_PATHS } from '~/utils/notation';
import type { Lod } from '~/utils/viewport';
import type { ScoreBand } from '~/utils/cleanupLens';
const props = defineProps<{ tile: MapTile; lod: Lod; hue: string; selected: boolean; hub: boolean; junction: boolean; dimmed?: boolean; tabStop?: boolean;
  /** Cleanup-lens styling; absent under the structure lens. */
  cleanup?: { band: ScoreBand; ghost: boolean; noStats: boolean; findings?: number } }>();
defineEmits<{ select: [id: string]; focus: [id: string] }>();
// Partitioned parents show their glyph and partition count on the right instead of a leading kind glyph.
const leadGlyph = computed(() => (props.tile.partitions ? '' : KIND_PATHS[props.tile.kind] ?? ''));
const classes = computed(() => {
  const c = props.cleanup;
  return { selected: props.selected, hub: props.hub, junction: props.junction, dimmed: props.dimmed, view: isView.value,
    ...(c ? { [`band-${c.band}`]: true, ghost: c.ghost, 'no-stats': c.noStats, shaded: c.band > 0 } : {}) };
});
// Inline rather than class rules: the hatch outranks the band and selection fills, and the ghost's dotted outline
// outranks the dashed outline of views, so a ghosted view still reads as a ghost.
const bodyStyle = computed(() => {
  const c = props.cleanup; if (!c?.noStats && !c?.ghost) return undefined;
  return { ...(c.noStats ? { fill: 'url(#no-stats-hatch)' } : {}), ...(c.ghost ? { strokeDasharray: '1 3' } : {}) };
});
// Right-hand items from the edge inwards: hub dot, ghost badge, partition count.
const ghostX = computed(() => TILE_W - (props.hub ? 16 : 8) - 9);
const partsRight = computed(() => TILE_W - (props.hub ? 16 : 8) - (props.cleanup?.ghost ? 13 : 0));
const GHOST_PATH = 'M0 9V4a4 4 0 0 1 8 0v5l-1.33-1.2L5.33 9 4 7.8 2.67 9 1.33 7.8Z';
const isView = computed(() => props.tile.kind === 'view' || props.tile.kind === 'materialized_view');
const label = computed(() => {
  let chars = TILE_LABEL_CHARS;
  if (leadGlyph.value) chars -= 2;
  if (props.tile.partitions) chars -= 2 + String(props.tile.partitions).length;
  if (props.hub) chars -= 1;
  if (props.cleanup?.ghost) chars -= 4; // the badge plus a gap, at bold-label widths
  return fitLabel(props.tile.name, chars);
});
const tooltip = computed(() => {
  const parts = [props.tile.id];
  if (props.tile.kind !== 'table') parts.push(props.tile.kind.replace('_', ' '));
  if (props.tile.partitions) parts.push(`${props.tile.partitions} partitions`);
  if (props.hub) parts.push('hub');
  if (props.junction) parts.push('junction table');
  const c = props.cleanup;
  if (c?.ghost) parts.push('cleanup candidate');
  else if (c?.findings) parts.push(`${c.findings} finding${c.findings === 1 ? '' : 's'}`);
  if (c?.noStats) parts.push('no usage statistics');
  return parts.join(' · ');
});
</script>
<template>
  <!-- A focusable button (one tab stop per cluster, chosen by the map): Enter focuses the table, Space selects it. -->
  <g class="tile" :class="classes" :transform="`translate(${tile.x} ${tile.y})`" :data-table="tile.id" :data-kind="tile.kind"
     :tabindex="tabStop ? 0 : -1" role="button" :aria-label="tooltip" :aria-current="selected ? 'true' : undefined"
     @click.stop="$emit('select', tile.id)" @dblclick.stop="$emit('focus', tile.id)"
     @keydown.enter.prevent.stop="$emit('focus', tile.id)" @keydown.space.prevent.stop="$emit('select', tile.id)">
    <title>{{ tooltip }}</title>
    <rect class="body" :width="TILE_W" :height="TILE_H" rx="5" :style="bodyStyle" />
    <!-- Under the cleanup lens the band fill carries the meaning, so the cluster tint is left off. -->
    <rect v-if="lod === 'blocks' && !cleanup" class="fill" :width="TILE_W" :height="TILE_H" rx="5" :style="{ fill: hue }" />
    <rect class="stripe" width="3" :height="TILE_H" rx="1.5" :style="{ fill: hue }" />
    <template v-if="lod !== 'blocks'">
      <path v-if="leadGlyph" class="kind" :d="leadGlyph" :transform="`translate(10 ${TILE_H / 2 - 5})`" />
      <text class="name" :x="leadGlyph ? 25 : 10" :y="TILE_H / 2 + 4" :style="{ fontWeight: tile.importance > 3 ? 600 : 400 }">{{ label }}</text>
      <g v-if="tile.partitions" class="parts" :data-partitions="tile.partitions">
        <text :x="partsRight" :y="TILE_H / 2 + 4" text-anchor="end">{{ tile.partitions }}</text>
        <path class="kind" :d="KIND_PATHS.partitioned" :transform="`translate(${partsRight - 14 - String(tile.partitions).length * 6.6} ${TILE_H / 2 - 5})`" />
      </g>
    </template>
    <path v-if="cleanup?.ghost" class="ghost-badge" data-badge="ghost" :d="GHOST_PATH" :transform="`translate(${ghostX} ${TILE_H / 2 - 4.5})`"><title>Cleanup candidate</title></path>
    <circle v-if="hub" class="hubdot" :cx="TILE_W - 8" :cy="TILE_H / 2" r="3" />
  </g>
</template>
<style scoped>
.tile { cursor: pointer; }
.tile .body { fill: var(--surface); stroke: var(--border); }
.tile.view .body { stroke-dasharray: 4 3; }
/* Cleanup lens. Band fills are light enough (dark enough in dark mode) that --text keeps 4.5:1 on them, so muted text
   and glyphs switch to --text on shaded tiles (rules at the end). Declared before the hover, focus and selection rules so those still win. */
.tile.band-1 .body { fill: var(--cleanup-1); }
.tile.band-2 .body { fill: var(--cleanup-2); }
.tile.band-3 .body { fill: var(--cleanup-3); }
.tile.band-4 .body { fill: var(--cleanup-4); }
/* A strong candidate reads as fading out: a dotted, heavier outline (dash pattern set inline) and a see-through fill. */
.tile.ghost .body { stroke: var(--text-muted); stroke-width: 1.75; stroke-linecap: round; fill-opacity: 0.55; }
.ghost-badge { fill: var(--text); fill-opacity: 0.8; }
.tile:hover .body { stroke: var(--accent); }
.tile:focus { outline: none; }
.tile:focus-visible .body { stroke: var(--accent); stroke-width: 2.5; }
.tile.dimmed { opacity: 0.4; }
.tile.selected .body { stroke: var(--accent); stroke-width: 2; fill: var(--accent-soft); }
/* Without text, a tinted block keeps each table visible and the cluster reads as a mosaic of its tables. */
.fill { fill-opacity: 0.28; } .tile.selected .fill { fill: var(--accent) !important; fill-opacity: 0.6; }
.name { font-size: 11.5px; fill: var(--text); }
.tile.junction .name, .tile.view .name { fill: var(--text-muted); font-style: italic; }
.parts text { font-size: 10.5px; fill: var(--text-muted); font-variant-numeric: tabular-nums; }
.kind { fill: none; stroke: var(--text-muted); stroke-width: 1.3; stroke-linejoin: round; stroke-linecap: round; }
.hubdot { fill: var(--accent); }
/* After the junction, view and glyph rules: muted text does not reach 4.5:1 on the darker bands. */
.tile.shaded .name, .tile.shaded .parts text { fill: var(--text); }
.tile.shaded .kind { stroke: var(--text); }
</style>
