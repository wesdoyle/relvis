<script setup lang="ts">
const props = defineProps<{ lens: 'structure' | 'cleanup'; hasFindings: boolean }>();
const emit = defineEmits<{ change: [lens: 'structure' | 'cleanup'] }>();
const options = [{ id: 'structure', label: 'Structure' }, { id: 'cleanup', label: 'Cleanup' }] as const;
function key(e: KeyboardEvent) {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  e.preventDefault();
  const i = options.findIndex((o) => o.id === props.lens);
  const next = options[(i + (e.key === 'ArrowRight' ? 1 : options.length - 1)) % options.length]!;
  emit('change', next.id);
  (e.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-lens="${next.id}"]`)?.focus();
}
</script>
<template>
  <div class="lens" role="radiogroup" aria-label="Lens" @keydown="key">
    <button v-for="o in options" :key="o.id" type="button" role="radio" :data-lens="o.id" :aria-checked="lens === o.id" :tabindex="lens === o.id ? 0 : -1"
      :title="o.id === 'cleanup' && !hasFindings ? 'No findings in this document' : undefined" @click="emit('change', o.id)">{{ o.label }}</button>
  </div>
</template>
<style scoped>
.lens { display: inline-flex; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
.lens button { font: inherit; font-size: 12px; padding: 4px 10px; border: 0; background: var(--surface); color: var(--text-muted); cursor: pointer; }
.lens button[aria-checked="true"] { background: var(--accent-soft); color: var(--text); font-weight: 600; }
.lens button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
</style>
