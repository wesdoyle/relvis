<script setup lang="ts">
/** Non-blocking notices over the top-left corner of a canvas view (layout fallback, empty states). */
defineProps<{ notices: Array<{ id: string; text: string }> }>();
</script>
<template>
  <div class="notices" aria-live="polite">
    <p v-for="n in notices" :key="n.id" class="notice" :data-notice="n.id">{{ n.text }}</p>
  </div>
</template>
<style scoped>
.notices { position: absolute; left: 12px; top: 12px; display: flex; flex-direction: column; gap: 6px; pointer-events: none; }
.notice { margin: 0; padding: 6px 10px; font-size: 12px; color: var(--text-muted); background: var(--surface); border: 1px solid var(--border); border-radius: 6px; }
</style>
