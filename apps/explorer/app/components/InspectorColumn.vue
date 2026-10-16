<script setup lang="ts">
import type { Column, SchemaDocument, Table } from '@flowerd/core/browser';
const props = defineProps<{ doc: SchemaDocument; table: Table; column: Column; note: string }>();
defineEmits<{ focus: [id: string]; select: [id: string]; note: [text: string] }>();
const cons = computed(() => props.doc.catalog.constraints.filter((k) => k.table === props.table.id && k.columns.includes(props.column.name)));
const idx = computed(() => props.doc.catalog.indexes.filter((i) => i.table === props.table.id && i.columns.includes(props.column.name)));
const rel = computed(() => props.doc.analysis.relationships.find((r) => r.from === props.table.id && r.fromColumns.includes(props.column.name)));
const referencedBy = computed(() => props.doc.analysis.relationships.filter((r) => r.to === props.table.id && r.toColumns.includes(props.column.name)));
const type = computed(() => props.doc.catalog.types.find((t) => t.id === props.column.type.replace(/\[\]$/, '')));
</script>
<template>
  <section>
    <h2 class="mono"><button type="button" class="link" @click="$emit('select', table.id)">{{ table.name }}</button>.{{ column.name }}</h2>
    <p class="mono"><span class="type" :class="{ unknown: column.type === 'unknown' }">{{ column.type }}</span> · {{ column.nullable ? 'nullable' : 'not null' }}<span v-if="column.identity"> · identity {{ column.identity }}</span></p>
    <p v-if="type"><button type="button" class="link" @click="$emit('select', type.id)">{{ type.kind }} {{ type.id }}<span v-if="type.labels"> ({{ type.labels.join(', ') }})</span></button></p>
    <p v-if="column.default !== null">default <code>{{ column.default }}</code></p>
    <p v-if="column.generated">generated <code>{{ column.generated }}</code></p>
    <p v-if="column.sequence">sequence <code>{{ column.sequence }}</code></p>
    <p v-if="column.comment" class="comment">{{ column.comment }}</p>
    <template v-if="rel">
      <h3>Foreign key</h3>
      <p><button type="button" class="link mono" @click="$emit('select', `rel:${rel.id}`)">{{ rel.id.split('.').pop() }}</button> → <button type="button" class="link mono" @click="$emit('focus', rel.to)">{{ rel.to }}</button> ({{ rel.toColumns.join(', ') }}) · {{ rel.fromCardinality }}-to-one{{ rel.fromOptional ? ', optional' : '' }}<span v-if="rel.audit" class="badge">audit</span></p>
    </template>
    <template v-if="referencedBy.length"><h3>Referenced by</h3><ul><li v-for="r in referencedBy" :key="r.id"><button type="button" class="link rowlink mono" @click="$emit('focus', r.from)">{{ r.from }} ({{ r.fromColumns.join(', ') }})</button></li></ul></template>
    <template v-if="cons.length"><h3>Constraints</h3><ul><li v-for="k in cons" :key="k.id" class="mono">{{ k.kind }} {{ k.name }}</li></ul></template>
    <template v-if="idx.length"><h3>Indexes</h3><ul><li v-for="i in idx" :key="i.id" class="mono">{{ i.name }}{{ i.unique ? ' unique' : '' }}</li></ul></template>
    <h3>Your note</h3>
    <textarea :value="note" aria-label="Your note" placeholder="Private note, stored in this browser only" @input="$emit('note', ($event.target as HTMLTextAreaElement).value)" />
  </section>
</template>
