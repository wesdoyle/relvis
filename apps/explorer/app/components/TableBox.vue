<script setup lang="ts">
import type { Column, Table } from '@flowerd/core/browser';
import { HEADER_H, ROW_H } from '~/utils/geometry';
import type { Lod } from '~/utils/viewport';
const props = defineProps<{ table: Table; columns: Column[]; foldedCount: number; width: number; height: number; hue: string; lod: Lod; selected: boolean; dimmed: boolean;
  pkColumns: Set<string>; fkColumns: Set<string>; indexedColumns: Set<string>; auditColumns: Set<string>; hubBadge?: number; truncated?: number; x?: number; y?: number }>();
const emit = defineEmits<{ select: [id: string]; focus: [id: string]; 'select-column': [id: string, column: string]; 'toggle-fold': [id: string]; 'expand-hub': [id: string] }>();
const kindGlyph = computed(() => ({ view: '◇', materialized_view: '◈', partitioned: '▤', partition: '▣', foreign: '⇄', table: '' })[props.table.kind]);
const typeX = computed(() => props.width - 10);
</script>
<template>
  <g class="table" :class="{ selected, dimmed }" :transform="`translate(${x ?? 0} ${y ?? 0})`" :data-table="table.id"
     @click.stop="emit('select', table.id)" @dblclick.stop="emit('focus', table.id)">
    <rect class="body" :width="width" :height="height" rx="8" />
    <rect class="stripe" :width="width" :height="4" rx="2" :style="{ fill: hue }" />
    <template v-if="lod !== 'blocks'">
      <text class="name" x="10" :y="HEADER_H / 2 + 5"><tspan v-if="kindGlyph" class="kind">{{ kindGlyph }} </tspan>{{ table.name }}</text>
      <text v-if="table.rowEstimate !== null && lod === 'full'" class="rows" :x="typeX" :y="HEADER_H / 2 + 5" text-anchor="end">{{ table.rowEstimate.toLocaleString() }}</text>
    </template>
    <template v-if="lod === 'full'">
      <line class="sep" x1="0" :x2="width" :y1="HEADER_H" :y2="HEADER_H" />
      <g v-for="(c, i) in columns" :key="c.name" class="column" :class="{ audit: auditColumns.has(c.name), pk: pkColumns.has(c.name) }" :data-column="c.name"
         :transform="`translate(0 ${HEADER_H + i * ROW_H})`" @click.stop="emit('select-column', table.id, c.name)">
        <rect class="row-hit" :width="width" :height="ROW_H" />
        <g v-if="pkColumns.has(c.name)" class="glyph" data-glyph="pk" transform="translate(7 6)"><circle cx="3.2" cy="3.2" r="2.4" /><path d="M5 5 L10 10 M8 8 L9.8 6.2" /></g>
        <g v-else-if="fkColumns.has(c.name)" class="glyph" data-glyph="fk" transform="translate(7 6)"><path d="M0.5 5 H9 M6 2 L9.2 5 L6 8" /></g>
        <text class="colname" x="24" y="15">{{ c.name }}</text>
        <text class="type mono" :x="typeX" y="15" text-anchor="end">{{ c.type }}</text>
        <circle v-if="!c.nullable" class="notnull" data-notnull :cx="width - 4" cy="11" r="1.8" />
        <rect v-if="indexedColumns.has(c.name)" class="idx" x="0" y="4" width="2" :height="ROW_H - 8" />
      </g>
      <g v-if="foldedCount" class="fold" data-fold :transform="`translate(0 ${HEADER_H + columns.length * ROW_H})`" @click.stop="emit('toggle-fold', table.id)">
        <rect class="row-hit" :width="width" :height="ROW_H" />
        <text class="colname muted" x="24" y="15">+{{ foldedCount }} columns</text>
      </g>
    </template>
    <g v-if="hubBadge" class="badge" data-hub :transform="`translate(${width - 6} -8)`" @click.stop="emit('expand-hub', table.id)">
      <rect x="-30" y="-9" width="40" height="18" rx="9" /><text x="-10" y="4" text-anchor="middle">+{{ hubBadge }}</text>
    </g>
    <g v-if="truncated" class="badge muted" :transform="`translate(${width - 6} ${height + 10})`"><text x="-10" y="4" text-anchor="middle">+{{ truncated }} more</text></g>
  </g>
</template>
<style scoped>
.table { cursor: pointer; }
.body { fill: var(--surface); stroke: var(--border); stroke-width: 1; }
.table.selected .body { stroke: var(--accent); stroke-width: 2; }
.table.dimmed { opacity: 0.35; }
.name { font-weight: 600; font-size: 13px; fill: var(--text); } .kind { fill: var(--text-muted); }
.rows { font-size: 10px; fill: var(--text-muted); font-family: var(--font-mono); }
.sep { stroke: var(--border); }
.row-hit { fill: transparent; } .column:hover .row-hit { fill: var(--accent-soft); }
.colname { font-size: 12px; fill: var(--text); } .type { font-size: 11px; fill: var(--text-muted); }
.glyph { fill: none; stroke: var(--text-muted); stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; } .pk .glyph { stroke: var(--accent); }
.audit .colname, .audit .type { fill: var(--text-muted); font-style: italic; }
.notnull { fill: var(--text); } .idx { fill: var(--accent); } .muted { fill: var(--text-muted); }
.badge rect { fill: var(--accent); } .badge text { fill: white; font-size: 11px; font-weight: 600; }
</style>
