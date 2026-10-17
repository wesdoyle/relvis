<script setup lang="ts">
import { partitionRoots, type SchemaDocument, type Table } from '@verdant/core/browser';
import { clusterHue } from '~/utils/palette';
import { clusterLabel } from '~/utils/clusterName';
const props = defineProps<{ doc: SchemaDocument; selected: string | null; focused: string | null; collapsed: Set<string>; clusterNames?: Record<string, string> }>();
const emit = defineEmits<{ select: [id: string]; focus: [id: string]; frameCluster: [id: string]; toggle: [id: string]; rename: [id: string, name: string] }>();
const nameOf = (c: { id: string; name: string }) => clusterLabel(c, props.clusterNames);
// Double-click (or F2) on a cluster name edits it in place; an empty name restores the extracted one.
const vFocus = { mounted: (el: HTMLInputElement) => { el.focus(); el.select(); } };
const editing = ref<string | null>(null);
const draft = ref('');
function startRename(c: { id: string; name: string }) { editing.value = c.id; draft.value = nameOf(c); }
function commitRename(id: string) { if (editing.value !== id) return; editing.value = null; emit('rename', id, draft.value); void nextTick(() => document.querySelector<HTMLElement>(`.rail [data-key="name:${CSS.escape(id)}"]`)?.focus()); }
function cancelRename() { const id = editing.value; editing.value = null; if (id) void nextTick(() => document.querySelector<HTMLElement>(`.rail [data-key="name:${CSS.escape(id)}"]`)?.focus()); }
const GLYPH: Record<string, string> = { view: '◇', materialized_view: '◈', partitioned: '▤', partition: '▣', foreign: '⇄', table: '' };
const tables = computed(() => new Map(props.doc.catalog.tables.map((t) => [t.id, t])));
// Same folding as core clustering and the map: each partition (at any depth) counts on its root's row.
const roots = computed(() => partitionRoots(props.doc.catalog));
const partitionCount = computed(() => {
  const m = new Map<string, number>();
  for (const root of roots.value.values()) m.set(root, (m.get(root) ?? 0) + 1);
  return m;
});
const clusterIds = computed(() => props.doc.analysis.clusters.map((c) => c.id));
const multiSchema = computed(() => new Set(props.doc.analysis.clusters.map((c) => c.schema)).size > 1);
const imp = (id: string) => props.doc.analysis.importance[id] ?? 0;
// Partitions are folded into their parent's row; clusters with no rows are skipped.
const groups = computed(() => props.doc.analysis.clusters.map((c) => {
  const rows = c.tables.map((id) => tables.value.get(id)).filter((t): t is Table => !!t && !roots.value.has(t.id))
    .sort((a, b) => imp(b.id) - imp(a.id) || a.id.localeCompare(b.id));
  return { ...c, rows };
}).filter((g) => g.rows.length > 0));
// One tab stop for the whole rail (a schema can have hundreds of rows): the last control focused in it, else the
// selected row, else the first control. Up/Down (Home/End) move focus between its controls.
const keys = computed(() => {
  const out: string[] = [];
  for (const c of groups.value) { out.push(`chev:${c.id}`, `name:${c.id}`); if (!props.collapsed.has(c.id)) for (const t of c.rows) out.push(`row:${t.id}`); }
  return out;
});
const lastFocused = ref<string | null>(null);
const tabStop = computed(() => {
  const all = new Set(keys.value);
  if (lastFocused.value && all.has(lastFocused.value)) return lastFocused.value;
  if (props.selected && all.has(`row:${props.selected}`)) return `row:${props.selected}`;
  return keys.value[0] ?? null;
});
const tab = (key: string) => (key === tabStop.value ? 0 : -1);
function onFocusin(e: FocusEvent) { const k = (e.target as HTMLElement).dataset?.key; if (k) lastFocused.value = k; }
function onKeydown(e: KeyboardEvent) {
  if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  // Arrows here move within the rail; they must not also reach the canvas key bindings on window.
  e.stopPropagation();
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') return;
  e.preventDefault();
  const nav = e.currentTarget as HTMLElement;
  const btns = [...nav.querySelectorAll<HTMLElement>('button[data-key]')];
  const i = btns.indexOf(e.target as HTMLElement);
  const j = e.key === 'Home' ? 0 : e.key === 'End' ? btns.length - 1 : Math.min(btns.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)));
  btns[j]?.focus();
}
</script>
<template>
  <nav class="rail" aria-label="Clusters and tables" @focusin="onFocusin" @keydown="onKeydown">
    <section v-for="c in groups" :key="c.id" class="cluster">
      <header>
        <button class="chev" :data-key="`chev:${c.id}`" :tabindex="tab(`chev:${c.id}`)" :aria-expanded="!collapsed.has(c.id)" :aria-label="`${collapsed.has(c.id) ? 'Expand' : 'Collapse'} ${nameOf(c)}`" @click="$emit('toggle', c.id)">{{ collapsed.has(c.id) ? '▸' : '▾' }}</button>
        <span class="swatch" :style="{ background: clusterHue(c.id, clusterIds) }" />
        <input v-if="editing === c.id" v-model="draft" class="rename" :aria-label="`Rename cluster ${c.id}`" v-focus
               @keydown.enter.prevent.stop="commitRename(c.id)" @keydown.esc.prevent.stop="cancelRename" @keydown.stop @blur="commitRename(c.id)" />
        <button v-else class="name" :data-key="`name:${c.id}`" :tabindex="tab(`name:${c.id}`)" :title="`${c.id} (double-click to rename)`" @click="$emit('frameCluster', c.id)" @dblclick="startRename(c)" @keydown.f2.prevent="startRename(c)"><span v-if="multiSchema" class="schema">{{ c.schema }} / </span>{{ nameOf(c) }}</button>
        <span class="count">{{ c.rows.length }}</span>
      </header>
      <ul v-if="!collapsed.has(c.id)">
        <li v-for="t in c.rows" :key="t.id">
          <button type="button" class="row" :data-key="`row:${t.id}`" :tabindex="tab(`row:${t.id}`)" :data-table="t.id" :title="t.id" :class="{ selected: selected === t.id, focused: focused === t.id }" :aria-current="selected === t.id ? 'true' : undefined"
                  @click="$emit('select', t.id)" @dblclick="$emit('focus', t.id)" @keydown.enter.shift.prevent="$emit('focus', t.id)">
            <span class="kind">{{ GLYPH[t.kind] }}</span><span class="tname">{{ t.name }}</span><span v-if="partitionCount.get(t.id)" class="parts">▤ {{ partitionCount.get(t.id) }}</span>
          </button>
        </li>
      </ul>
    </section>
  </nav>
</template>
<style scoped>
.rail { overflow: auto; height: 100%; padding: 4px 0 8px; font-size: 13px; }
header { display: flex; align-items: center; gap: 6px; padding: 5px 10px; position: sticky; top: 0; background: var(--surface); z-index: 1; }
.chev, .name { background: none; border: 0; color: inherit; cursor: pointer; font: inherit; padding: 0; }
.chev { width: 14px; color: var(--text-muted); font-size: 11px; }
.name { font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rename { font: inherit; font-weight: 600; min-width: 0; width: 100%; padding: 0 4px; border: 1px solid var(--accent); border-radius: 4px; background: var(--bg); color: var(--text); }
.schema { font-weight: 400; color: var(--text-muted); }
.swatch { width: 8px; height: 8px; border-radius: 2px; flex: none; }
.count { margin-left: auto; color: var(--text-muted); font-size: 11px; font-variant-numeric: tabular-nums; }
ul { list-style: none; margin: 0; padding: 0 0 6px; }
.row { display: flex; align-items: baseline; gap: 6px; width: 100%; box-sizing: border-box; padding: 2px 10px 2px 30px; cursor: pointer; white-space: nowrap; background: none; border: 0; color: inherit; font: inherit; text-align: left; }
.row:hover { background: var(--accent-soft); }
.row.selected { background: var(--accent-soft); box-shadow: inset 2px 0 0 var(--accent); }
.row.focused .tname { font-weight: 600; color: var(--accent); }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.kind { width: 12px; flex: none; color: var(--text-muted); text-align: center; }
.tname { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.parts { margin-left: auto; flex: none; color: var(--text-muted); font-size: 11px; }
</style>
