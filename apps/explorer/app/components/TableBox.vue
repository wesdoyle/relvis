<script setup lang="ts">
import type { Column, Table } from '@flowerd/core/browser';
import { HEADER_H, ROW_H } from '~/utils/geometry';
import type { Lod } from '~/utils/viewport';
const props = defineProps<{ table: Table; columns: Column[]; foldedCount: number; width: number; height: number; hue: string; lod: Lod; selected: boolean; dimmed: boolean;
  pkColumns: Set<string>; fkColumns: Set<string>; indexedColumns: Set<string>; auditColumns: Set<string>; hubBadge?: number; truncated?: number; x?: number; y?: number; highlightedColumns?: Set<string> }>();
const emit = defineEmits<{ select: [id: string]; focus: [id: string]; 'select-column': [id: string, column: string]; 'toggle-fold': [id: string]; 'expand-hub': [id: string] }>();
const KIND_PATHS: Record<string, string> = {
  view: 'M5 0.5 L9.5 5 L5 9.5 L0.5 5 Z',
  materialized_view: 'M5 0.5 L9.5 5 L5 9.5 L0.5 5 Z M5 3 L7 5 L5 7 L3 5 Z',
  partitioned: 'M0.5 0.5 H9.5 V9.5 H0.5 Z M0.5 3.8 H9.5 M0.5 6.6 H9.5',
  partition: 'M0.5 0.5 H9.5 V9.5 H0.5 Z M3 3 H7 V7 H3 Z',
  foreign: 'M1 3 H9 M7 1 L9 3 L7 5 M9 7 H1 M3 5 L1 7 L3 9',
};
const kindPath = computed(() => KIND_PATHS[props.table.kind] ?? '');
const nameX = computed(() => (kindPath.value ? 26 : 10));
// Rows with both PK and FK show two glyphs; shift every row's name so names stay aligned.
const colNameX = computed(() => (props.columns.some((c) => props.pkColumns.has(c.name) && props.fkColumns.has(c.name)) ? 34 : 24));
const typeX = computed(() => props.width - 10);
</script>
<template>
  <g class="table" :class="{ selected, dimmed }" :transform="`translate(${x ?? 0} ${y ?? 0})`" :data-table="table.id"
     @click.stop="emit('select', table.id)" @dblclick.stop="emit('focus', table.id)">
    <rect class="body" :width="width" :height="height" rx="8" />
    <rect class="stripe" :width="width" :height="4" rx="2" :style="{ fill: hue }" />
    <template v-if="lod !== 'blocks'">
      <g v-if="kindPath" class="kind" :data-kind="table.kind" :transform="`translate(10 ${HEADER_H / 2 - 5})`"><title>{{ table.kind.replace('_', ' ') }}</title><path :d="kindPath" /></g>
      <text class="name" :x="nameX" :y="HEADER_H / 2 + 5">{{ table.name }}</text>
      <text v-if="table.rowEstimate !== null && lod === 'full'" class="rows" :x="typeX" :y="HEADER_H / 2 + 5" text-anchor="end">{{ table.rowEstimate.toLocaleString() }}</text>
    </template>
    <template v-if="lod === 'full'">
      <line v-if="columns.length || foldedCount" class="sep" x1="0" :x2="width" :y1="HEADER_H" :y2="HEADER_H" />
      <g v-for="(c, i) in columns" :key="c.name" class="column" :class="{ audit: auditColumns.has(c.name), pk: pkColumns.has(c.name), hl: highlightedColumns?.has(c.name) }" :data-column="c.name"
         :transform="`translate(0 ${HEADER_H + i * ROW_H})`" @click.stop="emit('select-column', table.id, c.name)">
        <rect class="row-hit" :width="width" :height="ROW_H" />
        <g v-if="pkColumns.has(c.name)" class="glyph" data-glyph="pk" transform="translate(7 6)"><circle cx="3.2" cy="3.2" r="2.4" /><path d="M5 5 L10 10 M8 8 L9.8 6.2" /></g>
        <g v-if="fkColumns.has(c.name)" class="glyph fkg" data-glyph="fk" :transform="`translate(${pkColumns.has(c.name) ? 19 : 7} 6)`"><path d="M0.5 5 H9 M6 2 L9.2 5 L6 8" /></g>
        <text class="colname" :x="colNameX" y="15">{{ c.name }}</text>
        <text class="type mono" :x="typeX" y="15" text-anchor="end">{{ c.type }}</text>
        <circle v-if="!c.nullable" class="notnull" data-notnull :cx="width - 4" cy="11" r="1.8" />
        <rect v-if="indexedColumns.has(c.name)" class="idx" x="0" y="4" width="2" :height="ROW_H - 8" />
      </g>
      <g v-if="foldedCount" class="fold" data-fold :transform="`translate(0 ${HEADER_H + columns.length * ROW_H})`" @click.stop="emit('toggle-fold', table.id)" @dblclick.stop>
        <rect class="row-hit" :width="width" :height="ROW_H" />
        <text class="colname muted" :x="colNameX" y="15">+{{ foldedCount }} columns</text>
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
.table.dimmed { opacity: 0.35; }
.name { font-weight: 600; font-size: 13px; fill: var(--text); }
.kind { fill: none; stroke: var(--text-muted); stroke-width: 1.3; stroke-linejoin: round; stroke-linecap: round; }
.rows { font-size: 10px; fill: var(--text-muted); font-family: var(--font-mono); }
.sep { stroke: var(--border); }
.row-hit { fill: transparent; } .column:hover .row-hit, .column.hl .row-hit { fill: var(--accent-soft); }
.column.hl .colname { fill: var(--accent); font-weight: 600; }
.colname { font-size: 12px; fill: var(--text); } .type { font-size: 11px; fill: var(--text-muted); }
.glyph { fill: none; stroke: var(--text-muted); stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; } .pk .glyph[data-glyph="pk"] { stroke: var(--accent); }
.audit .colname, .audit .type { fill: var(--text-muted); font-style: italic; }
.notnull { fill: var(--text); } .idx { fill: var(--accent); } .muted { fill: var(--text-muted); }
.badge rect { fill: var(--accent); } .badge text { font-size: 11px; font-weight: 600; }
.badge:not(.muted) text { fill: white; }
.badge.muted text { fill: var(--text-muted); }
</style>
