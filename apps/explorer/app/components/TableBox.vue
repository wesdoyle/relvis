<script setup lang="ts">
import type { Column, Table } from '@flowerd/core/browser';
import { HEADER_H, ROW_H } from '~/utils/geometry';
import type { Lod } from '~/utils/viewport';
import { GHOST_PATH, KIND_PATHS } from '~/utils/notation';
const props = defineProps<{ table: Table; columns: Column[]; foldedCount: number; width: number; height: number; hue: string; lod: Lod; selected: boolean; dimmed: boolean;
  pkColumns: Set<string>; fkColumns: Set<string>; indexedColumns: Set<string>; auditColumns: Set<string>; hubBadge?: number; truncated?: number; showSchema?: boolean; x?: number; y?: number; highlightedColumns?: Set<string>; tabStop?: boolean; selectedColumn?: string | null;
  /** Cleanup lens: draw as a candidate, show the strongest evidence in the header, mark rows that lead an unused index. Never changes the box size. */
  ghost?: boolean; subtitle?: string | null; subtitleTitle?: string | null; unusedIndexColumns?: Set<string>; unusedIndexFolded?: string[] }>();
const emit = defineEmits<{ select: [id: string]; focus: [id: string]; 'select-column': [id: string, column: string]; 'toggle-fold': [id: string]; 'expand-hub': [id: string] }>();
const kindPath = computed(() => KIND_PATHS[props.table.kind] ?? '');
const nameX = computed(() => (kindPath.value ? 26 : 10));
// Rows with both PK and FK show two glyphs; shift every row's name so names stay aligned.
const colNameX = computed(() => (props.columns.some((c) => props.pkColumns.has(c.name) && props.fkColumns.has(c.name)) ? 34 : 24));
const typeX = computed(() => props.width - 10);
// The subtitle is a second line inside the existing header (the box does not grow, so layout is the same under both
// lenses): the name and kind glyph move up to make room. It is a short phrase made to fit; a measured cut with an
// ellipsis (character-width estimate for 10px text, full evidence in the tooltip) is only the fallback.
const hasSubtitle = computed(() => !!props.subtitle && props.lod === 'full');
const headY = computed(() => (hasSubtitle.value ? 5 : 0));
const subtitleText = computed(() => {
  const t = props.subtitle; if (!t) return null;
  const chars = Math.floor((props.width - 20) / 5.2);
  return t.length <= chars ? t : t.slice(0, chars - 1).trimEnd() + '\u2026';
});
// The unused-index mark sits just after the column name, so it can never reach the right-aligned type text: the box
// width reserves 7.4px per character of name and type, more than the 6.2 and 6.6 they take.
const markX = (name: string) => colNameX.value + name.length * 6.4 + 9;
</script>
<template>
  <!-- Focusable (one tab stop per scene, chosen by the view; arrows move focus between tables): Enter focuses the table, Space selects it, as on map tiles. -->
  <g class="table" :class="{ selected, dimmed, ghost }" :style="{ transform: `translate(${x ?? 0}px, ${y ?? 0}px)` }" :data-table="table.id"
     :tabindex="tabStop ? 0 : -1" role="button" :aria-label="table.id" :aria-current="selected ? 'true' : undefined"
     @click.stop="emit('select', table.id)" @dblclick.stop="emit('focus', table.id)" @keydown.enter.prevent.stop="emit('focus', table.id)" @keydown.space.prevent.stop="emit('select', table.id)">
    <rect class="body" :width="width" :height="height" rx="8" />
    <rect class="stripe" :width="width" :height="4" rx="2" :style="{ fill: hue }" />
    <template v-if="lod !== 'blocks'">
      <g v-if="kindPath" class="kind" :data-kind="table.kind" :transform="`translate(10 ${HEADER_H / 2 - 5 - headY})`"><title>{{ table.kind.replace('_', ' ') }}</title><path :d="kindPath" /></g>
      <text class="name" :x="nameX" :y="HEADER_H / 2 + 5 - headY"><tspan v-if="showSchema" class="schema">{{ table.schema }}.</tspan>{{ table.name }}</text>
      <text v-if="hasSubtitle" class="subtitle" data-subtitle :x="nameX" :y="HEADER_H - 6"><title>{{ subtitleTitle || subtitle }}</title>{{ subtitleText }}</text>
      <path v-if="ghost" class="ghost-badge" data-badge="ghost" :d="GHOST_PATH" :transform="`translate(${width - 19} ${HEADER_H / 2 - 4.5 - headY})`"><title>Cleanup candidate</title></path>
      <text v-if="table.rowEstimate !== null && lod === 'full'" class="rows" :x="typeX - (ghost ? 16 : 0)" :y="HEADER_H / 2 + 5 - headY" text-anchor="end">{{ table.rowEstimate.toLocaleString() }}</text>
    </template>
    <template v-if="lod === 'full'">
      <line v-if="columns.length || foldedCount" class="sep" x1="0" :x2="width" :y1="HEADER_H" :y2="HEADER_H" />
      <g v-for="(c, i) in columns" :key="c.name" class="column" :class="{ audit: auditColumns.has(c.name), pk: pkColumns.has(c.name), hl: highlightedColumns?.has(c.name), sel: selectedColumn === c.name }" :data-column="c.name"
         :transform="`translate(0 ${HEADER_H + i * ROW_H})`" @click.stop="emit('select-column', table.id, c.name)">
        <rect class="row-hit" :width="width" :height="ROW_H" />
        <rect v-if="selectedColumn === c.name" class="sel-bar" x="0" y="1" width="3" :height="ROW_H - 2" rx="1.5" />
        <g v-if="pkColumns.has(c.name)" class="glyph" data-glyph="pk" transform="translate(7 6)"><circle cx="3.2" cy="3.2" r="2.4" /><path d="M5 5 L10 10 M8 8 L9.8 6.2" /></g>
        <g v-if="fkColumns.has(c.name)" class="glyph fkg" data-glyph="fk" :transform="`translate(${pkColumns.has(c.name) ? 19 : 7} 6)`"><path d="M0.5 5 H9 M6 2 L9.2 5 L6 8" /></g>
        <text class="colname" :x="colNameX" y="15">{{ c.name }}</text>
        <text class="type mono" :x="typeX" y="15" text-anchor="end">{{ c.type }}</text>
        <g v-if="unusedIndexColumns?.has(c.name)" class="unused-mark" data-mark="unused-index" :transform="`translate(${markX(c.name)} 11)`"><title>Unused index</title><circle r="3.6" /><path d="M-2.5 2.5 L2.5 -2.5" /></g>
        <circle v-if="!c.nullable" class="notnull" data-notnull :cx="width - 4" cy="11" r="1.8" />
        <rect v-if="indexedColumns.has(c.name)" class="idx" x="0" y="4" width="2" :height="ROW_H - 8" />
      </g>
      <g v-if="foldedCount" class="fold" data-fold :transform="`translate(0 ${HEADER_H + columns.length * ROW_H})`" @click.stop="emit('toggle-fold', table.id)" @dblclick.stop>
        <rect class="row-hit" :width="width" :height="ROW_H" />
        <text class="colname muted" :x="colNameX" y="15">+{{ foldedCount }} columns</text>
        <g v-if="unusedIndexFolded?.length" class="unused-mark" data-mark="unused-index" data-folded :transform="`translate(${markX(`+${foldedCount} columns`) - 2} 11)`"><title>{{ unusedIndexFolded.length === 1 ? 'Unused index' : 'Unused indexes' }} on a hidden column: {{ unusedIndexFolded.join(', ') }}</title><circle r="3.6" /><path d="M-2.5 2.5 L2.5 -2.5" /></g>
      </g>
    </template>
    <g v-if="hubBadge" class="badge" data-hub :transform="`translate(${width - 6} -8)`" @click.stop="emit('expand-hub', table.id)" @dblclick.stop>
      <rect x="-30" y="-9" width="40" height="18" rx="9" /><text x="-10" y="4" text-anchor="middle">+{{ hubBadge }}</text>
    </g>
    <g v-if="truncated" class="badge muted" data-truncated :transform="`translate(${width - 2} ${height + 14})`"><text x="0" y="0" text-anchor="end">+{{ truncated }} more</text></g>
  </g>
</template>
<style scoped>
.table { cursor: pointer; }
.body { fill: var(--surface); stroke: var(--border); stroke-width: 1; }
.table.selected .body { stroke: var(--accent); stroke-width: 2; }
.table:focus { outline: none; }
.table:focus-visible .body { stroke: var(--accent); stroke-width: 3; }
.table.dimmed { opacity: 0.35; }
/* Cleanup lens: same dotted outline and see-through fill as ghost tiles on the map. */
.table.ghost .body { stroke: var(--text-muted); stroke-width: 1.75; stroke-linecap: round; stroke-dasharray: 1 3; fill-opacity: 0.7; }
.table.ghost.selected .body { stroke: var(--accent); }
.table.ghost:focus-visible .body { stroke: var(--accent); }
.ghost-badge { fill: var(--text); fill-opacity: 0.8; }
.subtitle { font-size: 10px; fill: var(--text-muted); }
.unused-mark { fill: none; stroke: var(--text-muted); stroke-width: 1.2; stroke-linecap: round; }
.name { font-weight: 600; font-size: 13px; fill: var(--text); } .name .schema { font-weight: 400; fill: var(--text-muted); }
.kind { fill: none; stroke: var(--text-muted); stroke-width: 1.3; stroke-linejoin: round; stroke-linecap: round; }
.rows { font-size: 10px; fill: var(--text-muted); font-family: var(--font-mono); }
.sep { stroke: var(--border); }
.row-hit { fill: transparent; } .column:hover .row-hit, .column.hl .row-hit { fill: var(--accent-soft); }
.column.hl .colname { fill: var(--accent); font-weight: 600; }
.column.sel .row-hit { fill: var(--accent-soft); } .column.sel .colname { fill: var(--text); font-weight: 600; } .sel-bar { fill: var(--accent); }
.colname { font-size: 12px; fill: var(--text); } .type { font-size: 11px; fill: var(--text-muted); }
.glyph { fill: none; stroke: var(--text-muted); stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; } .pk .glyph[data-glyph="pk"] { stroke: var(--accent); }
.audit .colname, .audit .type { fill: var(--text-muted); font-style: italic; }
.notnull { fill: var(--text); } .idx { fill: var(--accent); } .muted { fill: var(--text-muted); }
.badge rect { fill: var(--accent); } .badge text { font-size: 11px; font-weight: 600; }
.badge:not(.muted) text { fill: var(--on-accent); }
.badge.muted text { fill: var(--text-muted); }
</style>
