<script setup lang="ts">
import { clusterLabel } from '~/utils/clusterName';
import { NOTE_MAX, NOTE_HINT_AT } from '~/utils/notes';
import type { SchemaDocument, Table } from '@verdant/core/browser';
import { tableDdl } from '~/utils/ddl';
import InspectorHealth from './InspectorHealth.vue';
const props = defineProps<{ doc: SchemaDocument; table: Table; note: string; hidden: boolean; pinned: boolean; clusterNames?: Record<string, string>; lens?: 'structure' | 'cleanup'; dismissed?: Set<string> }>();
const clusterText = computed(() => { const id = props.doc.analysis.tableCluster[props.table.id]; const c = props.doc.analysis.clusters.find((x) => x.id === id); return id ? (c ? clusterLabel(c, props.clusterNames) : id) : ''; });
defineEmits<{ focus: [id: string]; select: [id: string]; note: [text: string]; toggleHidden: []; togglePinned: []; startPath: []; dismiss: [findingId: string]; restore: [findingId: string] }>();
const MAX_CHILDREN = 5;
const noDismissed = new Set<string>();
const cols = computed(() => props.doc.catalog.columns.filter((c) => c.table === props.table.id).sort((a, b) => a.ordinal - b.ordinal));
const cons = computed(() => props.doc.catalog.constraints.filter((k) => k.table === props.table.id));
const pk = computed(() => new Set(cons.value.find((k) => k.kind === 'primary')?.columns ?? []));
const fkCols = computed(() => new Set(cons.value.filter((k) => k.kind === 'foreign').flatMap((k) => k.columns)));
const uniqueCols = computed(() => new Set(cons.value.filter((k) => k.kind === 'unique').flatMap((k) => k.columns)));
const otherCons = computed(() => cons.value.filter((k) => k.kind !== 'primary' && k.kind !== 'foreign'));
const idx = computed(() => props.doc.catalog.indexes.filter((i) => i.table === props.table.id));
const idxCols = computed(() => new Set(idx.value.map((i) => i.columns[0]).filter(Boolean)));
const out = computed(() => props.doc.analysis.relationships.filter((r) => r.from === props.table.id));
const inn = computed(() => props.doc.analysis.relationships.filter((r) => r.to === props.table.id));
const cluster = computed(() => props.doc.analysis.tableCluster[props.table.id]);
const hub = computed(() => props.doc.analysis.hubs.find((h) => h.table === props.table.id));
const junction = computed(() => props.doc.analysis.junctions.find((j) => j.table === props.table.id));
const children = computed(() => props.doc.catalog.tables.filter((t) => t.partitionOf === props.table.id || t.inherits.includes(props.table.id)));
const shownChildren = computed(() => children.value.slice(0, MAX_CHILDREN));
const known = computed(() => new Set(props.doc.catalog.tables.map((t) => t.id)));
const ddl = computed(() => tableDdl(props.doc, props.table.id));
const metaParts = computed(() => [props.table.rowEstimate !== null ? `≈ ${props.table.rowEstimate.toLocaleString()} rows` : null, size(props.table.sizeBytes)].filter((x): x is string => !!x));
const isView = computed(() => props.table.kind === 'view' || props.table.kind === 'materialized_view');
const size = (b: number | null) => b === null ? null : b < 1e6 ? `${Math.round(b / 1e3)} kB` : b < 1e9 ? `${(b / 1e6).toFixed(1)} MB` : `${(b / 1e9).toFixed(2)} GB`;
</script>
<template>
  <section>
    <h2 class="mono" tabindex="-1">{{ table.id }} <span class="badge">{{ table.kind.replace('_', ' ') }}</span><span v-if="hub" class="badge">hub · {{ hub.inbound }} in</span><span v-if="junction" class="badge">junction</span></h2>
    <p v-if="table.comment" class="comment">{{ table.comment }}</p>
    <p v-if="metaParts.length || cluster" class="meta">
      <template v-for="(m, i) in metaParts" :key="m"><template v-if="i">{{ ' · ' }}</template>{{ m }}</template>
      <template v-if="cluster"><template v-if="metaParts.length">{{ ' · ' }}</template>cluster <button type="button" class="link" @click="$emit('select', cluster)">{{ clusterText }}</button></template>
    </p>
    <div class="actions">
      <button type="button" @click="$emit('focus', table.id)">Focus</button>
      <button type="button" @click="$emit('startPath')">Find path from here…</button>
      <button type="button" :aria-pressed="pinned" @click="$emit('togglePinned')">{{ pinned ? 'Unpin' : 'Pin' }}</button>
      <button type="button" :aria-pressed="hidden" @click="$emit('toggleHidden')">{{ hidden ? 'Show' : 'Hide' }}</button>
    </div>
    <InspectorHealth v-if="lens === 'cleanup'" :doc="doc" :table="table.id" :dismissed="dismissed ?? noDismissed" @dismiss="$emit('dismiss', $event)" @restore="$emit('restore', $event)" />
    <details v-else class="health-fold">
      <summary>Health</summary>
      <InspectorHealth :doc="doc" :table="table.id" :dismissed="dismissed ?? noDismissed" :heading="false" @dismiss="$emit('dismiss', $event)" @restore="$emit('restore', $event)" />
    </details>
    <h3>Columns ({{ cols.length }})</h3>
    <ul class="cols">
      <li v-for="c in cols" :key="c.name">
        <button type="button" class="link rowlink mono" :data-col="c.name" @click="$emit('select', `${table.id}.${c.name}`)">
          {{ c.name }} <span class="type" :class="{ unknown: c.type === 'unknown' }">{{ c.type }}</span>
          <span v-if="pk.has(c.name)" class="badge">PK</span><span v-if="fkCols.has(c.name)" class="badge">FK</span><span v-if="uniqueCols.has(c.name)" class="badge">UQ</span><span v-if="idxCols.has(c.name)" class="badge">IDX</span><span v-if="!c.nullable && !isView" class="badge">NN</span><span v-if="c.default !== null" class="badge" :title="c.default">DEF</span>
        </button>
      </li>
    </ul>
    <h3>References out ({{ out.length }})</h3>
    <ul>
      <li v-for="r in out" :key="r.id"><button v-if="known.has(r.to)" type="button" class="link rowlink" :data-ref-out="r.id" @click="$emit('focus', r.to)">{{ r.fromColumns.join(', ') }} → <span class="mono">{{ r.to }}</span> ({{ r.toColumns.join(', ') }})<span v-if="r.audit" class="badge">audit</span></button>
        <span v-else class="rowlink" :data-ref-out="r.id">{{ r.fromColumns.join(', ') }} → <span class="mono">{{ r.to }}</span> ({{ r.toColumns.join(', ') }})<span v-if="r.audit" class="badge">audit</span></span></li>
    </ul>
    <h3>Referenced by ({{ inn.length }})</h3>
    <ul>
      <li v-for="r in inn" :key="r.id"><button v-if="known.has(r.from)" type="button" class="link rowlink" :data-ref-in="r.id" @click="$emit('focus', r.from)"><span class="mono">{{ r.from }}</span> ({{ r.fromColumns.join(', ') }}) → {{ r.toColumns.join(', ') }}<span v-if="r.audit" class="badge">audit</span></button>
        <span v-else class="rowlink" :data-ref-in="r.id"><span class="mono">{{ r.from }}</span> ({{ r.fromColumns.join(', ') }}) → {{ r.toColumns.join(', ') }}<span v-if="r.audit" class="badge">audit</span></span></li>
    </ul>
    <template v-if="otherCons.length"><h3>Constraints</h3><ul><li v-for="k in otherCons" :key="k.id" class="mono">{{ k.name }}: {{ k.definition ?? `${k.kind.toUpperCase()} (${k.columns.join(', ')})` }}</li></ul></template>
    <template v-if="idx.length"><h3>Indexes ({{ idx.length }})</h3><ul><li v-for="i in idx" :key="i.id" class="mono" :title="i.definition">{{ i.name }} ({{ i.columns.join(', ') }}){{ i.unique ? ' unique' : '' }}{{ i.predicate ? ' partial' : '' }}</li></ul></template>
    <template v-if="table.partitionOf || table.inherits.length || children.length">
      <h3>Hierarchy</h3>
      <ul>
        <li v-if="table.partitionOf">partition of <TableLink :id="table.partitionOf!" :known="known" @focus="$emit('focus', $event)" /> {{ table.partitionBound }}</li>
        <li v-for="p in table.inherits" :key="p">inherits <TableLink :id="p" :known="known" @focus="$emit('focus', $event)" /></li>
        <li v-if="children.length" class="muted" data-children-count>{{ children.length }} {{ children.length === 1 ? 'child' : 'children' }}</li>
        <li v-for="c in shownChildren" :key="c.id"><button type="button" class="link mono" @click="$emit('focus', c.id)">{{ c.id }}</button> <span class="type">{{ c.kind }}</span></li>
        <li v-if="children.length > MAX_CHILDREN" class="muted">and {{ children.length - MAX_CHILDREN }} more</li>
      </ul>
    </template>
    <h3>Your note</h3>
    <textarea :value="note" aria-label="Your note" :maxlength="NOTE_MAX" placeholder="Private note, stored in this browser only" @input="$emit('note', ($event.target as HTMLTextAreaElement).value)" />
    <p v-if="note.length >= NOTE_MAX - NOTE_HINT_AT" class="muted" data-note-hint>{{ NOTE_MAX - note.length }} characters left</p>
    <h3>DDL</h3>
    <pre class="mono" tabindex="0" aria-label="DDL excerpt">{{ ddl }}</pre>
  </section>
</template>
