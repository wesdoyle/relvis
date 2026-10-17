<script setup lang="ts">
import type { SchemaDocument } from '@verdant/core/browser';
const props = defineProps<{ doc: SchemaDocument; open: boolean }>();
const emit = defineEmits<{ close: []; select: [id: string] }>();
const LIMIT = 20;
const uid = useId();
const titleId = `${uid}-title`;
const cat = computed(() => props.doc.catalog);
const warnings = computed(() => cat.value.extraction.warnings);
const known = computed(() => new Set(cat.value.tables.map((t) => t.id)));
const constraintTable = computed(() => new Map(cat.value.constraints.map((c) => [c.id, c.table])));
/** The table a warning's object names: a table id, or a constraint id (its table). Null when it is neither or not in the catalog. */
function tableOf(object: string | undefined): string | null {
  if (!object) return null;
  if (known.value.has(object)) return object;
  const t = constraintTable.value.get(object);
  return t && known.value.has(t) ? t : null;
}
const groups = computed(() => {
  const m = new Map<string, typeof warnings.value>();
  for (const w of warnings.value) { const g = m.get(w.code); if (g) g.push(w); else m.set(w.code, [w]); }
  return [...m].map(([code, items]) => ({ code, items }));
});
const toggled = ref(new Set<string>()); // groups flipped away from their default (open when <= LIMIT items)
const expanded = ref(new Set<string>()); // groups showing every item
const isOpen = (code: string, n: number) => (n <= LIMIT) !== toggled.value.has(code);
function flip(set: Ref<Set<string>>, code: string) { const s = new Set(set.value); if (!s.delete(code)) s.add(code); set.value = s; }
const flipOpen = (code: string) => flip(toggled, code);
const showAll = (code: string) => flip(expanded, code);
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const extractedAt = computed(() => { const d = new Date(cat.value.database.extractedAt); return Number.isNaN(d.getTime()) ? 'unknown' : d.toLocaleString(); });
const counts = computed(() => [
  count(cat.value.tables.length, 'table', 'tables'), count(cat.value.columns.length, 'column', 'columns'),
  count(cat.value.constraints.length, 'constraint', 'constraints'), count(cat.value.indexes.length, 'index', 'indexes'),
  count(cat.value.types.length, 'type', 'types'),
]);

const copyStatus = ref('');
let copyTimer: ReturnType<typeof setTimeout> | null = null;
async function copyJson() {
  if (copyTimer) clearTimeout(copyTimer);
  const text = JSON.stringify(warnings.value, null, 2);
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) copyStatus.value = 'Clipboard is not available in this browser.';
  else {
    try { await navigator.clipboard.writeText(text); copyStatus.value = 'Copied'; }
    catch { copyStatus.value = "Couldn't copy to the clipboard."; }
  }
  copyTimer = setTimeout(() => { copyStatus.value = ''; }, 4000);
}
onBeforeUnmount(() => { if (copyTimer) clearTimeout(copyTimer); });

const dialog = ref<HTMLElement | null>(null);
const closeBtn = ref<HTMLElement | null>(null);
let returnTo: HTMLElement | null = null;
function remember() { returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null; }
watch(() => props.open, (o) => {
  if (o) { remember(); copyStatus.value = ''; void nextTick(() => closeBtn.value?.focus()); }
  else { const el = returnTo; returnTo = null; if (el && el.isConnected) void nextTick(() => el.focus()); }
});
onMounted(() => { if (props.open) { remember(); closeBtn.value?.focus(); } });
const FOCUSABLE = 'a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])';
/** Document-level (capture) so Esc and Tab are contained even when focus has dropped to the body. */
function key(e: KeyboardEvent) {
  if (!props.open || !dialog.value) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); emit('close'); return; }
  if (e.key !== 'Tab') return;
  const els = [...dialog.value.querySelectorAll<HTMLElement>(FOCUSABLE)];
  e.preventDefault();
  if (!els.length) { dialog.value.focus(); return; }
  const first = els[0]!; const last = els[els.length - 1]!; const a = document.activeElement;
  if (!dialog.value.contains(a)) first.focus();
  else if (e.shiftKey && a === first) last.focus();
  else if (!e.shiftKey && a === last) first.focus();
  else {
    // Focus can be on the dialog container itself (not in the list): Tab goes to the first control, Shift+Tab to the last.
    const i = els.indexOf(a as HTMLElement);
    if (i < 0) (e.shiftKey ? last : first).focus();
    else els[i + (e.shiftKey ? -1 : 1)]!.focus();
  }
}
watch(() => props.open, (o) => { if (o) document.addEventListener('keydown', key, true); else document.removeEventListener('keydown', key, true); });
onMounted(() => { if (props.open) document.addEventListener('keydown', key, true); });
onBeforeUnmount(() => document.removeEventListener('keydown', key, true));
</script>
<template>
  <div v-if="open" class="report-backdrop" @click.self="emit('close')">
    <div ref="dialog" class="report" role="dialog" aria-modal="true" :aria-labelledby="titleId" tabindex="-1">
      <header>
        <h2 :id="titleId">Extraction report</h2>
        <button ref="closeBtn" type="button" class="close" aria-label="Close" @click="emit('close')">×</button>
      </header>
      <div class="body" tabindex="0">
        <dl class="summary">
          <dt>Database</dt><dd class="mono">{{ cat.database.name }}</dd>
          <dt>Server version</dt><dd>{{ cat.database.serverVersion ?? '—' }}</dd>
          <dt>Source</dt><dd>{{ cat.database.source }}</dd>
          <dt>Extracted at</dt><dd>{{ extractedAt }}</dd>
          <dt>Contents</dt><dd>{{ counts.join(' · ') }}</dd>
        </dl>
        <div class="actions">
          <h3>{{ count(warnings.length, 'warning', 'warnings') }}</h3>
          <button v-if="warnings.length" type="button" data-copy @click="copyJson">Copy JSON</button>
          <span role="status" class="status">{{ copyStatus }}</span>
        </div>
        <p v-if="!warnings.length" class="none">Nothing was skipped or unreadable.</p>
        <section v-for="g in groups" :key="g.code" :data-group="g.code" class="group">
          <button type="button" class="toggle" data-group-toggle :aria-expanded="isOpen(g.code, g.items.length) ? 'true' : 'false'" @click="flipOpen(g.code)">
            <span aria-hidden="true">{{ isOpen(g.code, g.items.length) ? '▾' : '▸' }}</span>
            <span class="mono">{{ g.code }}</span><span class="n">{{ g.items.length }}</span>
          </button>
          <template v-if="isOpen(g.code, g.items.length)">
            <ul>
              <li v-for="(w, i) in (expanded.has(g.code) ? g.items : g.items.slice(0, LIMIT))" :key="i">
                <span class="msg">{{ w.message }}</span>
                <TableLink v-if="tableOf(w.object)" :id="tableOf(w.object)!" :known="known" @focus="(id: string) => emit('select', id)">{{ w.object }}</TableLink>
                <span v-else-if="w.object" class="mono obj">{{ w.object }}</span>
              </li>
            </ul>
            <button v-if="g.items.length > LIMIT && !expanded.has(g.code)" type="button" class="more" data-show-all @click="showAll(g.code)">Show all {{ g.items.length }}</button>
          </template>
        </section>
      </div>
    </div>
  </div>
</template>
<style scoped>
.report-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.25); display: flex; justify-content: center; align-items: flex-start; padding-top: 8vh; z-index: 10; }
.report { width: min(44rem, 92vw); max-height: 80vh; display: flex; flex-direction: column; background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: 12px; box-shadow: 0 20px 60px rgba(0,0,0,0.25); overflow: hidden; }
header { display: flex; align-items: center; justify-content: space-between; padding: 10px 14px; border-bottom: 1px solid var(--border); }
h2 { margin: 0; font-size: 15px; }
h3 { margin: 0; font-size: 13px; flex: 1; }
.close { font: inherit; font-size: 18px; line-height: 1; background: none; border: 0; color: inherit; cursor: pointer; padding: 2px 8px; border-radius: 4px; }
.body { overflow: auto; padding: 10px 14px 14px; }
.summary { display: grid; grid-template-columns: max-content 1fr; gap: 3px 14px; margin: 0 0 12px; font-size: 13px; }
.summary dt { color: var(--text-muted); }
.summary dd { margin: 0; overflow-wrap: anywhere; }
.actions { display: flex; align-items: center; gap: 10px; margin-bottom: 6px; }
.actions button, .more { font: inherit; font-size: 12px; padding: 2px 10px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); color: var(--text); cursor: pointer; }
.status { font-size: 12px; color: var(--text-muted); }
.none { font-size: 13px; color: var(--text-muted); margin: 6px 0; }
.group { border-top: 1px solid var(--border); padding: 4px 0; }
.toggle { display: flex; align-items: center; gap: 8px; width: 100%; font: inherit; font-size: 13px; text-align: left; background: none; border: 0; color: inherit; cursor: pointer; padding: 4px 0; }
.n { margin-left: auto; color: var(--text-muted); font-size: 12px; }
ul { list-style: none; margin: 0 0 4px; padding: 0 0 0 20px; }
li { display: flex; flex-direction: column; gap: 1px; padding: 3px 0; font-size: 12.5px; }
.obj, li :deep(.link) { font-size: 12px; color: var(--text-muted); overflow-wrap: anywhere; }
li :deep(.link) { background: none; border: 0; padding: 0; text-align: left; cursor: pointer; color: var(--accent); text-decoration: underline; font-family: var(--font-mono); }
.more { margin-left: 20px; }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
</style>
