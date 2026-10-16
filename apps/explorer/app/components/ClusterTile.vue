<script setup lang="ts">
import { TILE_W, TILE_H, TILE_LABEL_CHARS, fitLabel, type MapTile } from '~/utils/mapLayout';
import { KIND_PATHS } from '~/utils/notation';
import type { Lod } from '~/utils/viewport';
const props = defineProps<{ tile: MapTile; lod: Lod; hue: string; selected: boolean; hub: boolean; junction: boolean; dimmed?: boolean; tabStop?: boolean }>();
defineEmits<{ select: [id: string]; focus: [id: string] }>();
// Partitioned parents show their glyph and partition count on the right instead of a leading kind glyph.
const leadGlyph = computed(() => (props.tile.partitions ? '' : KIND_PATHS[props.tile.kind] ?? ''));
const isView = computed(() => props.tile.kind === 'view' || props.tile.kind === 'materialized_view');
const label = computed(() => {
  let chars = TILE_LABEL_CHARS;
  if (leadGlyph.value) chars -= 2;
  if (props.tile.partitions) chars -= 2 + String(props.tile.partitions).length;
  if (props.hub) chars -= 1;
  return fitLabel(props.tile.name, chars);
});
const tooltip = computed(() => {
  const parts = [props.tile.id];
  if (props.tile.kind !== 'table') parts.push(props.tile.kind.replace('_', ' '));
  if (props.tile.partitions) parts.push(`${props.tile.partitions} partitions`);
  if (props.hub) parts.push('hub');
  if (props.junction) parts.push('junction table');
  return parts.join(' · ');
});
</script>
<template>
  <!-- A focusable button (one tab stop per cluster, chosen by the map): Enter focuses the table, Space selects it. -->
  <g class="tile" :class="{ selected, hub, junction, dimmed, view: isView }" :transform="`translate(${tile.x} ${tile.y})`" :data-table="tile.id" :data-kind="tile.kind"
     :tabindex="tabStop ? 0 : -1" role="button" :aria-label="tooltip" :aria-current="selected ? 'true' : undefined"
     @click.stop="$emit('select', tile.id)" @dblclick.stop="$emit('focus', tile.id)"
     @keydown.enter.prevent.stop="$emit('focus', tile.id)" @keydown.space.prevent.stop="$emit('select', tile.id)">
    <title>{{ tooltip }}</title>
    <rect class="body" :width="TILE_W" :height="TILE_H" rx="5" />
    <rect v-if="lod === 'blocks'" class="fill" :width="TILE_W" :height="TILE_H" rx="5" :style="{ fill: hue }" />
    <rect class="stripe" width="3" :height="TILE_H" rx="1.5" :style="{ fill: hue }" />
    <template v-if="lod !== 'blocks'">
      <path v-if="leadGlyph" class="kind" :d="leadGlyph" :transform="`translate(10 ${TILE_H / 2 - 5})`" />
      <text class="name" :x="leadGlyph ? 25 : 10" :y="TILE_H / 2 + 4" :style="{ fontWeight: tile.importance > 3 ? 600 : 400 }">{{ label }}</text>
      <g v-if="tile.partitions" class="parts" :data-partitions="tile.partitions">
        <text :x="TILE_W - (hub ? 16 : 8)" :y="TILE_H / 2 + 4" text-anchor="end">{{ tile.partitions }}</text>
        <path class="kind" :d="KIND_PATHS.partitioned" :transform="`translate(${TILE_W - (hub ? 16 : 8) - 14 - String(tile.partitions).length * 6.6} ${TILE_H / 2 - 5})`" />
      </g>
    </template>
    <circle v-if="hub" class="hubdot" :cx="TILE_W - 8" :cy="TILE_H / 2" r="3" />
  </g>
</template>
<style scoped>
.tile { cursor: pointer; }
.tile .body { fill: var(--surface); stroke: var(--border); }
.tile.view .body { stroke-dasharray: 4 3; }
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
</style>
