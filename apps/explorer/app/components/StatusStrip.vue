<script setup lang="ts">
import type { StatusCounts } from '~/utils/statusCounts';
defineProps<{ counts: StatusCounts | null; chips: Array<{ key: string; label: string }>; coverage?: string | null }>();
defineEmits<{ removeChip: [key: string] }>();
</script>
<template>
  <footer class="status" aria-live="polite">
    <template v-if="counts">
      <span>{{ counts.tables }} {{ counts.tables === 1 ? 'table' : 'tables' }} shown</span><span v-if="counts.hidden">· {{ counts.hidden }} hidden</span><span>· {{ counts.edges }} {{ counts.edges === 1 ? 'relationship' : 'relationships' }}</span>
    </template>
    <span v-if="coverage" class="coverage" data-coverage>{{ coverage }}</span>
    <span v-for="c in chips" :key="c.key" class="chip">{{ c.label }} <button :aria-label="`remove ${c.label}`" @click="$emit('removeChip', c.key)">×</button></span>
  </footer>
</template>
<style scoped>
.status { grid-column: 1 / -1; display: flex; gap: 8px; align-items: center; padding: 4px 12px; border-top: 1px solid var(--border); background: var(--surface); font-size: 12px; color: var(--text-muted); min-width: 0; overflow: hidden; white-space: nowrap; }
.coverage { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.chip { background: var(--accent-soft); color: var(--text); border-radius: 10px; padding: 1px 4px 1px 8px; }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; border-radius: 4px; }
.chip button { border: 0; background: none; cursor: pointer; color: inherit; font: inherit; padding: 0 3px; }
</style>
