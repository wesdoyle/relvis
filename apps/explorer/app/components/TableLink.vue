<script setup lang="ts">
// A focus link for a table id; plain text when the table is not in the catalog (e.g. a cross-schema FK target that was not extracted).
defineProps<{ id: string; known: Set<string> }>();
defineEmits<{ focus: [id: string] }>();
</script>
<template>
  <button v-if="known.has(id)" type="button" class="link mono" @click="$emit('focus', id)"><slot>{{ id }}</slot></button>
  <span v-else class="mono"><slot>{{ id }}</slot></span>
</template>
