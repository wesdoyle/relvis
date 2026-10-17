<script setup lang="ts">
/** Page-level dismissible messages, stacked at the top centre of the canvas area. */
export interface NoticeItem { id: string; text: string; action?: { label: string; run: () => void } }
defineProps<{ items: NoticeItem[] }>();
defineEmits<{ dismiss: [id: string] }>();
</script>
<template>
  <div v-if="items.length" class="notices" role="status" aria-live="polite">
    <div v-for="n in items" :key="n.id" class="notice" :data-notice="n.id">
      <span class="text">{{ n.text }}</span>
      <button v-if="n.action" type="button" class="act" @click="n.action.run()">{{ n.action.label }}</button>
      <button type="button" class="x" :aria-label="`Dismiss: ${n.text}`" @click="$emit('dismiss', n.id)">×</button>
    </div>
  </div>
</template>
<style scoped>
.notices { position: absolute; top: 8px; left: 50%; transform: translateX(-50%); z-index: 6; display: flex; flex-direction: column; gap: 6px; align-items: center; width: max-content; max-width: calc(100% - 24px); pointer-events: none; }
.notice { pointer-events: auto; display: flex; align-items: center; gap: 8px; padding: 6px 8px 6px 12px; font-size: 13px; background: var(--surface); color: var(--text); border: 1px solid var(--border); border-left: 3px solid var(--accent); border-radius: 8px; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15); }
.act { font: inherit; font-size: 12px; padding: 1px 8px; border: 1px solid var(--accent); border-radius: 6px; background: var(--accent-soft); color: var(--text); cursor: pointer; }
.x { font: inherit; background: none; border: 0; color: var(--text-muted); cursor: pointer; padding: 0 4px; border-radius: 4px; }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
</style>
