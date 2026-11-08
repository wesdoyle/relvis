<script setup lang="ts">
import type { SchemaDocument } from '@verdant/core/browser';
import { buildSearchIndex, search, type SearchHit } from '@verdant/core/browser';
const props = defineProps<{ doc: SchemaDocument; open: boolean; initialQuery: string }>();
const emit = defineEmits<{ close: []; pick: [hit: SearchHit, mods: { shift: boolean }]; query: [q: string] }>();
const uid = useId();
const listId = `${uid}-list`; const optId = (i: number) => `${uid}-opt-${i}`;
const index = computed(() => buildSearchIndex(props.doc));
const q = ref(props.initialQuery); const cursor = ref(0); const input = ref<HTMLInputElement | null>(null); const list = ref<HTMLElement | null>(null);
const hits = computed(() => search(index.value, q.value));
let returnTo: HTMLElement | null = null;
watch(hits, () => { cursor.value = 0; });
watch(q, (v) => { if (props.open) emit('query', v); });
watch(() => props.open, (o) => {
  if (o) {
    returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    q.value = props.initialQuery; cursor.value = 0;
    void nextTick(() => { input.value?.focus(); input.value?.select(); });
  } else {
    const el = returnTo; returnTo = null;
    if (el && el.isConnected) void nextTick(() => el.focus());
  }
});
onMounted(() => { if (props.open) { returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null; input.value?.focus(); } });
watch(cursor, () => { void nextTick(() => list.value?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' })); });
const dialog = ref<HTMLElement | null>(null);
/** Document-level (capture) containment for when focus has dropped to the body: Esc closes, Tab returns to the input. */
function outside(e: KeyboardEvent) {
  if (!props.open || dialog.value?.contains(document.activeElement)) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); emit('close'); }
  else if (e.key === 'Tab') { e.preventDefault(); input.value?.focus(); }
}
watch(() => props.open, (o) => { if (o) document.addEventListener('keydown', outside, true); else document.removeEventListener('keydown', outside, true); });
onMounted(() => { if (props.open) document.addEventListener('keydown', outside, true); });
onBeforeUnmount(() => document.removeEventListener('keydown', outside, true));
function key(e: KeyboardEvent) {
  if (e.key === 'Tab') {
    // The input is the only tab stop; keep focus inside the dialog.
    e.preventDefault(); input.value?.focus(); return;
  }
  if (e.key === 'Enter' && (e.isComposing || e.keyCode === 229)) return;
  if (e.key === 'ArrowDown') { e.preventDefault(); cursor.value = Math.min(hits.value.length - 1, cursor.value + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); cursor.value = Math.max(0, cursor.value - 1); }
  else if (e.key === 'Enter') { e.preventDefault(); const h = hits.value[cursor.value]; if (h) emit('pick', h, { shift: e.shiftKey }); }
  else if (e.key === 'Escape') { e.preventDefault(); emit('close'); }
}
</script>
<template>
  <div v-if="open" class="palette-backdrop" @click.self="emit('close')">
    <div ref="dialog" class="palette" role="dialog" aria-modal="true" aria-label="Search" @keydown="key">
      <input ref="input" v-model="q" role="combobox" type="text" autocomplete="off" spellcheck="false" aria-label="Search tables, columns and types"
             aria-autocomplete="list" :aria-expanded="hits.length > 0 ? 'true' : 'false'" :aria-controls="listId" :aria-activedescendant="hits.length ? optId(cursor) : undefined"
             placeholder="table, table.column, col:name, type:jsonb, or words from comments" />
      <ul :id="listId" ref="list" role="listbox" aria-label="Results">
        <li v-for="(h, i) in hits" :id="optId(i)" :key="h.id" role="option" data-hit :aria-selected="i === cursor ? 'true' : 'false'" :class="{ active: i === cursor, [h.kind]: true }"
            @mouseenter="cursor = i" @click="(e: MouseEvent) => emit('pick', h, { shift: e.shiftKey })" @mousedown.prevent>
          <span class="kind">{{ h.kind }}</span><span class="label mono">{{ h.label }}</span><span class="detail">{{ h.detail }}</span>
        </li>
      </ul>
      <p v-if="q.trim() && !hits.length" class="empty" role="status">No matches</p>
      <p class="help">Enter: focus · Shift-Enter: add to path · Esc: close</p>
    </div>
  </div>
</template>
<style scoped>
.palette-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.25); display: flex; justify-content: center; align-items: flex-start; padding-top: 12vh; z-index: 10; }
.palette { width: min(44rem, 92vw); background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: 12px; box-shadow: 0 20px 60px rgba(0,0,0,0.25); overflow: hidden; }
input { width: 100%; box-sizing: border-box; padding: 12px 14px; font: inherit; font-size: 15px; border: 0; border-bottom: 1px solid var(--border); background: transparent; color: var(--text); outline: none; }
input:focus-visible { box-shadow: inset 0 -2px 0 var(--accent); }
ul { list-style: none; margin: 0; padding: 4px 0; max-height: 50vh; overflow: auto; }
ul:empty { display: none; }
li { display: grid; align-items: center; grid-template-columns: 4.5rem minmax(0, 1fr) minmax(0, 1fr); gap: 10px; padding: 6px 14px; cursor: pointer; font-size: 13px; }
li.active { background: var(--accent-soft); }
.label { font-family: var(--font-mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kind { color: var(--text-muted); font-size: 11px; text-transform: uppercase; }
.detail { color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.empty { margin: 0; padding: 10px 14px; font-size: 13px; color: var(--text-muted); }
.help { margin: 0; padding: 6px 14px; font-size: 11px; color: var(--text-muted); border-top: 1px solid var(--border); }
</style>
