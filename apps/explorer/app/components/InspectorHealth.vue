<script setup lang="ts">
import { computed } from 'vue';
import { coverageLine, partitionRoots, rolledUpTableStats, type SchemaDocument } from '@flowerd/core/browser';
const props = withDefaults(defineProps<{ doc: SchemaDocument; table: string; dismissed: Set<string>; heading?: boolean }>(), { heading: true });
defineEmits<{ dismiss: [id: string]; restore: [id: string] }>();
const roots = computed(() => partitionRoots(props.doc.catalog));
const isRoot = computed(() => new Set(roots.value.values()).has(props.table));
// A partition root's findings include its partitions' because the map draws one tile per root; a partition lists only its own.
const findings = computed(() => props.doc.analysis.findings.filter((f) => f.category === 'cleanup'
  && (f.subject.table === props.table || (isRoot.value && roots.value.get(f.subject.table) === props.table))));
// Roots show the sum over their partitions (the same rollup the rules use); a partition shows its own counters.
const stats = computed(() => {
  const s = props.doc.stats;
  if (!s) return undefined;
  return isRoot.value ? rolledUpTableStats(props.doc.catalog, s).get(props.table) : s.tables[props.table];
});
const n = (v: number | null) => (v === null ? 'not collected' : v.toLocaleString('en-US'));
// ISO dates, as in the findings' evidence lines.
const d = (v: string | null) => (v === null ? 'never' : v.slice(0, 10));
const actionLabel = (verb: string, f: { rule: string; subject: { id: string } }) => `${verb} ${f.rule} finding for ${f.subject.id}`;
const rows = computed(() => {
  const s = stats.value;
  if (!s) return [];
  return [
    { label: 'Reads', value: `${n(s.seqScan)} sequential · ${n(s.idxScan)} index` },
    { label: 'Writes', value: `${n(s.insertedRows)} inserted · ${n(s.updatedRows)} updated · ${n(s.deletedRows)} deleted` },
    { label: 'Rows', value: `${n(s.liveRows)} live · ${n(s.deadRows)} dead` },
    { label: 'Last vacuum', value: `vacuum ${d(s.lastVacuum)} · autovacuum ${d(s.lastAutovacuum)}` },
    { label: 'Last analyze', value: `analyze ${d(s.lastAnalyze)} · autoanalyze ${d(s.lastAutoanalyze)}` },
    { label: 'Last scan', value: `sequential ${d(s.lastSeqScan)} · index ${d(s.lastIdxScan)}` },
  ];
});
</script>
<template>
  <div class="health">
    <h3 v-if="heading">Health</h3>
    <p v-if="!findings.length" class="muted">No cleanup findings.</p>
    <ul v-else class="findings">
      <li v-for="f in findings" :key="f.id" :data-finding="f.id" :class="{ dismissed: dismissed.has(f.id) }">
        <p>
          <span class="badge" :data-severity="f.severity">{{ f.severity }} severity</span><span class="badge" :data-confidence="f.confidence">{{ f.confidence }} confidence</span>
          <span v-if="dismissed.has(f.id)" class="badge">Dismissed</span>
        </p>
        <p data-summary :class="{ struck: dismissed.has(f.id) }">{{ f.summary }}</p>
        <ul class="evidence"><li v-for="(e, i) in f.evidence" :key="i" class="muted">{{ e }}</li></ul>
        <button v-if="dismissed.has(f.id)" type="button" class="link" data-action="restore" :aria-label="actionLabel('Restore', f)" @click="$emit('restore', f.id)">Restore</button>
        <button v-else type="button" class="link" data-action="dismiss" :aria-label="actionLabel('Dismiss', f)" @click="$emit('dismiss', f.id)">Dismiss</button>
      </li>
    </ul>
    <p v-if="!doc.stats" class="muted">No usage statistics in this document.</p>
    <template v-else>
      <p v-if="!stats" class="muted">No usage statistics for this table.</p>
      <dl v-else class="stats">
        <template v-for="r in rows" :key="r.label"><dt :data-stat="r.label">{{ r.label }}</dt><dd>{{ r.value }}</dd></template>
      </dl>
      <p class="muted">{{ coverageLine(doc) }}</p>
    </template>
  </div>
</template>
<style>
.inspector .health .findings > li { padding: 4px 0 8px; border-bottom: 1px solid var(--border); }
/* Marked by the Dismissed label and a strike-through; fading the text would take it below AA contrast. */
.inspector .health .struck { text-decoration: line-through; }
.inspector .health .evidence { margin: 2px 0 4px; }
.inspector .health dl.stats { display: grid; grid-template-columns: max-content 1fr; gap: 2px 10px; margin: 6px 0; }
.inspector .health dl.stats dt { color: var(--text-muted); }
.inspector .health dl.stats dd { margin: 0; overflow-wrap: anywhere; }
</style>
