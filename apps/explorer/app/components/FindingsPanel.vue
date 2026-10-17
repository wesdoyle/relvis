<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import { coverageLine, formatFindingsMarkdown, FINDING_RULE_ORDER, FINDING_RULE_TITLES, type Finding, type SchemaDocument, type Severity } from '@flowerd/core/browser';
const props = defineProps<{ doc: SchemaDocument; dismissed: Set<string>; clusterNames?: Record<string, string> }>();
const emit = defineEmits<{ focus: [tableId: string]; select: [id: string]; dismiss: [id: string]; restore: [id: string] }>();
const severityId = useId();

const RANK = { high: 0, medium: 1, low: 2 } as const;
const minSeverity = ref<Severity>('low');
const includeLowConfidence = ref(true);
const showDismissed = ref(false);

// The filters match the formatter's (category, minimum severity, low confidence), so the export copies what the list shows.
const visible = computed(() => props.doc.analysis.findings.filter((f) => f.category === 'cleanup'
  && RANK[f.severity] <= RANK[minSeverity.value]
  && (includeLowConfidence.value || f.confidence !== 'low')
  && (showDismissed.value || !props.dismissed.has(f.id))));
const byRank = (a: Finding, b: Finding) => RANK[a.severity] - RANK[b.severity] || RANK[a.confidence] - RANK[b.confidence] || (a.subject.id < b.subject.id ? -1 : a.subject.id > b.subject.id ? 1 : 0);
const groups = computed(() => FINDING_RULE_ORDER
  .map((rule) => ({ rule, title: FINDING_RULE_TITLES[rule], findings: visible.value.filter((f) => f.rule === rule).sort(byRank) }))
  .filter((g) => g.findings.length > 0));

const clusterOf = computed(() => {
  const m = new Map<string, string>();
  for (const c of props.doc.analysis.clusters) for (const t of c.tables) m.set(t, props.clusterNames?.[c.id] ?? c.name);
  return m;
});
const actionLabel = (verb: string, f: Finding) => `${verb} ${f.rule} finding for ${f.subject.id}`;

// Clicking a row opens the subject's table (an index's or view's own table) in the focus view and selects that table.
function open(f: Finding) { emit('focus', f.subject.table); emit('select', f.subject.table); }

// One tab stop for the whole list: the last control focused in it, else the first row. Up/Down move between rows
// (keeping to the row button or the action button); Left/Right move between a row and its action.
const lastFocused = ref<string | null>(null);
const keys = computed(() => groups.value.flatMap((g) => g.findings.flatMap((f) => [`row:${f.id}`, `act:${f.id}`])));
const tabStop = computed(() => (lastFocused.value && keys.value.includes(lastFocused.value) ? lastFocused.value : keys.value[0] ?? null));
const tab = (key: string) => (key === tabStop.value ? 0 : -1);
function onFocusin(e: FocusEvent) { const k = (e.target as HTMLElement).dataset?.key; if (k) lastFocused.value = k; }
function onKeydown(e: KeyboardEvent, f: Finding) {
  const target = e.target as HTMLElement; const key = target.dataset.key; if (!key) return;
  if (e.key === 'Enter' && key.startsWith('row:')) { e.preventDefault(); open(f); return; }
  if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  const list = (e.currentTarget as HTMLElement).closest('[data-list]')!;
  const kind = key.slice(0, 4);
  let next: string | undefined;
  if (e.key === 'ArrowLeft') next = `row:${f.id}`;
  else if (e.key === 'ArrowRight') next = `act:${f.id}`;
  else {
    const same = keys.value.filter((k) => k.startsWith(kind));
    const i = same.indexOf(key);
    next = same[e.key === 'Home' ? 0 : e.key === 'End' ? same.length - 1 : Math.min(same.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))];
  }
  if (next) list.querySelector<HTMLElement>(`[data-key="${CSS.escape(next)}"]`)?.focus();
}

// Dismissing removes the row (unless dismissed rows are shown), and the focused button with it; focus then goes to the
// row that took its place, the previous row when it was the last, or the list when nothing is left.
const listEl = ref<HTMLElement | null>(null);
const rowIds = computed(() => groups.value.flatMap((g) => g.findings.map((f) => f.id)));
let refocus: { id: string; index: number } | null = null;
function dismiss(f: Finding) { refocus = { id: f.id, index: rowIds.value.indexOf(f.id) }; emit('dismiss', f.id); }
watch(rowIds, (now) => {
  const r = refocus; refocus = null;
  const list = listEl.value; if (!r || !list) return;
  const el = (key: string) => list.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
  // Still listed (Show dismissed is on): its Dismiss button became Restore.
  if (now.includes(r.id)) { el(`act:${r.id}`)?.focus(); return; }
  const next = now[Math.min(r.index, now.length - 1)];
  if (next) el(`row:${next}`)?.focus(); else list.focus();
}, { flush: 'post' });

const copyStatus = ref<string | null>(null);
async function copy() {
  const md = formatFindingsMarkdown(props.doc, { exclude: props.dismissed, minSeverity: minSeverity.value, includeLowConfidence: includeLowConfidence.value });
  try {
    if (!navigator.clipboard) throw new Error('no clipboard');
    await navigator.clipboard.writeText(md);
    copyStatus.value = 'Copied';
  } catch {
    copyStatus.value = "Couldn't copy — the browser blocked clipboard access.";
  }
}
</script>
<template>
  <div class="findings-panel">
    <p class="coverage muted" data-coverage>{{ coverageLine(doc) }}</p>
    <div class="filters">
      <span class="field"><label :for="severityId">Minimum severity</label>
        <select :id="severityId" v-model="minSeverity" data-filter="severity"><option value="low">low</option><option value="medium">medium</option><option value="high">high</option></select>
      </span>
      <label class="check"><input v-model="includeLowConfidence" type="checkbox" data-filter="low-confidence"> Include low confidence</label>
      <label class="check"><input v-model="showDismissed" type="checkbox" data-filter="show-dismissed"> Show dismissed</label>
    </div>
    <div class="export">
      <button type="button" class="link" data-action="copy" @click="copy">Copy as Markdown</button>
      <span class="muted" role="status" data-copy-status>{{ copyStatus }}</span>
      <span v-if="showDismissed" class="muted" data-export-note>Dismissed findings are not exported.</span>
    </div>
    <div ref="listEl" class="list" data-list tabindex="-1" aria-label="Findings" @focusin="onFocusin">
      <p v-if="!groups.length" class="muted empty">No findings match these filters.</p>
      <section v-for="g in groups" :key="g.rule">
        <h3 :data-rule-heading="g.rule">{{ g.title }} ({{ g.findings.length }})</h3>
        <ul>
          <li v-for="f in g.findings" :key="f.id" :data-row="f.id" :class="{ dismissed: dismissed.has(f.id) }">
            <button type="button" class="row" :data-finding="f.id" :data-key="`row:${f.id}`" :tabindex="tab(`row:${f.id}`)"
                    :title="clusterOf.get(f.subject.table) ? `${f.subject.id} — ${clusterOf.get(f.subject.table)}` : f.subject.id"
                    @click="open(f)" @keydown="onKeydown($event, f)">
              <span class="subject mono" :class="{ struck: dismissed.has(f.id) }">{{ f.subject.id }}</span>
              <span class="summary">{{ f.summary }}</span>
              <span class="badges">
                <span class="badge" :data-severity="f.severity">{{ f.severity }} severity</span><span class="badge" :data-confidence="f.confidence">{{ f.confidence }} confidence</span>
                <span v-if="dismissed.has(f.id)" class="badge">Dismissed</span>
              </span>
            </button>
            <button v-if="dismissed.has(f.id)" type="button" class="link act" data-action="restore" :data-key="`act:${f.id}`" :tabindex="tab(`act:${f.id}`)" :aria-label="actionLabel('Restore', f)"
                    @click="$emit('restore', f.id)" @keydown="onKeydown($event, f)">Restore</button>
            <button v-else type="button" class="link act" data-action="dismiss" :data-key="`act:${f.id}`" :tabindex="tab(`act:${f.id}`)" :aria-label="actionLabel('Dismiss', f)"
                    @click="dismiss(f)" @keydown="onKeydown($event, f)">Dismiss</button>
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>
<style scoped>
.findings-panel { display: flex; flex-direction: column; min-height: 0; font-size: 12px; color: var(--text); }
.muted { color: var(--text-muted); }
.coverage { margin: 8px 12px 4px 24px; }
.filters { display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: center; margin: 4px 12px 4px 24px; }
.field { display: inline-flex; gap: 6px; align-items: center; }
select { font: inherit; font-size: 12px; color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 4px; padding: 1px 4px; }
.check { display: inline-flex; gap: 4px; align-items: center; }
.export { display: flex; flex-wrap: wrap; gap: 2px 8px; align-items: baseline; margin: 2px 12px 6px 24px; min-height: 18px; }
.list { flex: 1; min-height: 0; overflow: auto; padding: 0 12px 12px 24px; border-top: 1px solid var(--border); }
h3 { margin: 10px 0 4px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-muted); font-weight: 600; }
ul { list-style: none; margin: 0; padding: 0; }
li { display: flex; gap: 6px; align-items: flex-start; border-bottom: 1px solid var(--border); }
.row { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; text-align: left; font: inherit; color: inherit; background: none; border: 0; padding: 6px 4px; cursor: pointer; border-radius: 4px; }
/* Not --accent-soft: the badges use it and would disappear into a hovered row. */
.row:hover { background: var(--bg); }
.subject { font-family: var(--font-mono); font-size: 11px; overflow-wrap: anywhere; }
.summary { overflow-wrap: anywhere; }
.struck { text-decoration: line-through; }
.badge { display: inline-block; font-size: 10px; line-height: 15px; padding: 0 5px; border-radius: 4px; background: var(--accent-soft); color: var(--text); margin-right: 4px; font-weight: 500; }
.link { font: inherit; font-size: 12px; color: var(--accent); background: none; border: 0; padding: 2px 4px; cursor: pointer; border-radius: 4px; text-decoration: underline; }
.act { flex: none; margin-top: 6px; }
.empty { margin: 10px 0; }
.list:focus { outline: none; }
.list:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
button:focus-visible, select:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
</style>
