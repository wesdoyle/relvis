<script setup lang="ts">
import type { Relationship, SchemaDocument } from '@flowerd/core/browser';
const props = defineProps<{ doc: SchemaDocument; rel: Relationship }>();
defineEmits<{ focus: [id: string]; select: [id: string] }>();
const k = computed(() => props.doc.catalog.constraints.find((x) => x.id === props.rel.id));
</script>
<template>
  <section>
    <h2 class="mono">{{ rel.id.split('.').pop() }}<span v-if="rel.audit" class="badge">audit</span></h2>
    <p><button type="button" class="link mono" @click="$emit('focus', rel.from)">{{ rel.from }}</button> ({{ rel.fromColumns.join(', ') }}) → <button type="button" class="link mono" @click="$emit('focus', rel.to)">{{ rel.to }}</button> ({{ rel.toColumns.join(', ') }})</p>
    <p>{{ rel.fromCardinality === 'many' ? 'many-to-one' : 'one-to-one' }}, {{ rel.fromOptional ? 'optional' : 'mandatory' }} on the referencing side</p>
    <ul v-if="k?.references">
      <li>on delete: {{ k.references.onDelete }}</li><li>on update: {{ k.references.onUpdate }}</li><li>match: {{ k.references.match }}</li>
      <li v-if="k.references.deferrable">deferrable{{ k.references.initiallyDeferred ? ', initially deferred' : '' }}</li>
    </ul>
  </section>
</template>
