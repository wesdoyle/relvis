<script setup lang="ts">
defineProps<{ shown: number; hidden: number; edges: number; chips: Array<{ key: string; label: string }> }>();
defineEmits<{ removeChip: [key: string] }>();
</script>
<template>
  <footer class="status">
    <span>{{ shown }} tables shown</span><span v-if="hidden">· {{ hidden }} hidden</span><span>· {{ edges }} relationships</span>
    <span v-for="c in chips" :key="c.key" class="chip">{{ c.label }} <button :aria-label="`remove ${c.label}`" @click="$emit('removeChip', c.key)">×</button></span>
  </footer>
</template>
<style scoped>
.status { grid-column: 1 / -1; display: flex; gap: 8px; align-items: center; padding: 4px 12px; border-top: 1px solid var(--border); background: var(--surface); font-size: 12px; color: var(--text-muted); min-width: 0; overflow: hidden; white-space: nowrap; }
.chip { background: var(--accent-soft); color: var(--text); border-radius: 10px; padding: 1px 4px 1px 8px; }
.chip button { border: 0; background: none; cursor: pointer; color: inherit; font: inherit; padding: 0 3px; }
</style>
