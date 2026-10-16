<script setup lang="ts">
const { doc, error, loading, reload } = useSchemaDocument();
const { state } = useViewState();
// Placeholders until personal state moves to localStorage; replaced (not mutated) so watchers see changes.
const hidden = ref(new Set<string>());
const unfolded = ref(new Set<string>());
function toggleFold(id: string) { const next = new Set(unfolded.value); if (next.has(id)) next.delete(id); else next.add(id); unfolded.value = next; }
</script>
<template>
  <main class="app">
    <ErrorPanel v-if="error" :error="error" @retry="reload" />
    <p v-else-if="loading || !doc" class="loading">Loading schema…</p>
    <section v-else class="stage">
      <MapView v-if="state.view === 'map'" :doc="doc" />
      <FocusView v-else :doc="doc" :hidden="hidden" :unfolded="unfolded" @toggle-fold="toggleFold" />
    </section>
  </main>
</template>
<style scoped>
.stage { grid-row: 1 / 4; grid-column: 1 / 4; min-width: 0; min-height: 0; }
.loading { padding: 16px; color: var(--text-muted); }
</style>
