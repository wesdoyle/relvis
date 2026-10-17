<script setup lang="ts">
import type { SchemaDocument } from '@verdant/core/browser';
import { resolveSelection } from '~/utils/selection';
const props = defineProps<{ doc: SchemaDocument; sel: string | null; notes: Record<string, string>; hiddenTables: Set<string>; pinned: Set<string>; clusterNames?: Record<string, string>; lens?: 'structure' | 'cleanup'; dismissed?: Set<string> }>();
defineEmits<{ focus: [id: string]; select: [id: string]; note: [id: string, text: string]; toggleHidden: [id: string]; togglePinned: [id: string]; startPath: [id: string]; dismiss: [findingId: string]; restore: [findingId: string] }>();
const s = computed(() => resolveSelection(props.doc, props.sel));
const root = ref<HTMLElement | null>(null);
// When a selection change comes from inside the inspector, the focused row is replaced; move focus to the new heading.
// flush 'pre' runs before the DOM patch, so activeElement still tells where focus was.
watch(() => props.sel, async () => {
  const inside = !!root.value && root.value.contains(document.activeElement);
  if (!inside) return;
  await nextTick();
  root.value?.querySelector<HTMLElement>('h2')?.focus();
}, { flush: 'pre' });
</script>
<template>
  <div ref="root" class="inspector">
    <p v-if="!s" class="empty">Select a table, column or relationship.</p>
    <InspectorTable v-else-if="s.kind === 'table'" :key="s.table.id" :doc="doc" :table="s.table" :cluster-names="clusterNames" :lens="lens" :dismissed="dismissed" :note="notes[s.table.id] ?? ''" :hidden="hiddenTables.has(s.table.id)" :pinned="pinned.has(s.table.id)"
      @focus="$emit('focus', $event)" @select="$emit('select', $event)" @note="$emit('note', s.table.id, $event)"
      @toggle-hidden="$emit('toggleHidden', s.table.id)" @toggle-pinned="$emit('togglePinned', s.table.id)" @start-path="$emit('startPath', s.table.id)" @dismiss="$emit('dismiss', $event)" @restore="$emit('restore', $event)" />
    <InspectorColumn v-else-if="s.kind === 'column'" :key="`${s.table.id}.${s.column.name}`" :doc="doc" :table="s.table" :column="s.column" :note="notes[`${s.table.id}.${s.column.name}`] ?? ''"
      @focus="$emit('focus', $event)" @select="$emit('select', $event)" @note="$emit('note', `${s.table.id}.${s.column.name}`, $event)" />
    <InspectorRelationship v-else-if="s.kind === 'relationship'" :doc="doc" :rel="s.rel" @focus="$emit('focus', $event)" @select="$emit('select', $event)" />
    <InspectorCluster v-else-if="s.kind === 'cluster'" :doc="doc" :cluster="s.cluster" :cluster-names="clusterNames" @focus="$emit('focus', $event)" @select="$emit('select', $event)" />
    <section v-else>
      <h2 class="mono" tabindex="-1">{{ s.type.id }} <span class="badge">{{ s.type.kind }}</span></h2>
      <p v-if="s.type.comment" class="comment">{{ s.type.comment }}</p>
      <template v-if="s.type.labels?.length"><h3>Labels</h3><ul><li v-for="l in s.type.labels" :key="l" class="mono">{{ l }}</li></ul></template>
      <p v-if="s.type.baseType">base <code>{{ s.type.baseType }}</code></p>
      <template v-if="s.type.fields?.length"><h3>Fields</h3><ul><li v-for="f in s.type.fields" :key="f.name" class="mono">{{ f.name }} <span class="type">{{ f.type }}</span></li></ul></template>
    </section>
  </div>
</template>
<style>
.inspector { padding: 4px 12px 16px; font-size: 13px; line-height: 1.4; }
.inspector h2 { font-size: 15px; margin: 4px 0; padding: 0; text-transform: none; letter-spacing: 0; color: var(--text); font-weight: 600; overflow-wrap: anywhere; }
.inspector h3 { font-size: 11px; text-transform: uppercase; color: var(--text-muted); margin: 14px 0 4px; letter-spacing: 0.05em; font-weight: 600; }
.inspector p { margin: 4px 0; }
.inspector h2:focus { outline: none; }
.inspector h2:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px; }
.inspector .empty, .inspector .muted, .inspector .meta, .inspector .type { color: var(--text-muted); }
.inspector .type { font-size: 11px; font-family: var(--font-mono); }
.inspector .type.unknown { opacity: 0.6; font-style: italic; }
.inspector .comment { font-style: italic; }
.inspector ul { list-style: none; margin: 0; padding: 0; }
.inspector li { padding: 1px 0; overflow-wrap: anywhere; }
.inspector button.link { all: unset; box-sizing: border-box; cursor: pointer; color: var(--accent); border-radius: 4px; }
.inspector button.link:hover { text-decoration: underline; }
.inspector button.link:focus-visible, .inspector .actions button:focus-visible, .inspector textarea:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.inspector button.rowlink { display: block; width: 100%; padding: 1px 2px; white-space: normal; overflow-wrap: anywhere; }
.inspector .mono { font-size: 12px; }
.inspector h2.mono { font-size: 14px; }
.inspector .badge { display: inline-block; font-size: 10px; line-height: 15px; padding: 0 5px; border-radius: 4px; background: var(--accent-soft); color: var(--text); margin-left: 4px; font-family: var(--font-ui); font-weight: 500; vertical-align: middle; }
.inspector pre { font-size: 11px; line-height: 1.45; background: var(--bg); padding: 8px; border-radius: 6px; overflow: auto; max-height: 16rem; margin: 0; border: 1px solid var(--border); }
.inspector textarea { width: 100%; box-sizing: border-box; min-height: 4rem; font: inherit; background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 6px; resize: vertical; }
.inspector summary { cursor: pointer; font-size: 11px; text-transform: uppercase; color: var(--text-muted); letter-spacing: 0.05em; font-weight: 600; margin: 14px 0 4px; }
.inspector .actions { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
.inspector .actions button { font: inherit; font-size: 12px; padding: 3px 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); color: var(--text); cursor: pointer; }
.inspector .actions button:hover { border-color: var(--accent); }
</style>
