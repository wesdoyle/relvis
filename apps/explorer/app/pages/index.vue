<script setup lang="ts">
const { doc, error, loading, reload } = useSchemaDocument();
const { state, focus } = useViewState();
// Placeholders until personal state moves to localStorage; replaced (not mutated) so watchers see changes.
const hidden = ref(new Set<string>());
const unfolded = ref(new Set<string>());
function toggleFold(id: string) { const next = new Set(unfolded.value); if (next.has(id)) next.delete(id); else next.add(id); unfolded.value = next; }
// Temporary table list so the focus view is reachable before the map exists (removed with the map view).
const tableIds = computed(() => (doc.value?.catalog.tables.map((t) => t.id) ?? []).sort());
</script>
<template>
  <main class="app">
    <ErrorPanel v-if="error" :error="error" @retry="reload" />
    <p v-else-if="loading || !doc" class="loading">Loading schema…</p>
    <template v-else>
      <nav class="temp-tables" aria-label="Tables">
        <p class="db">{{ doc.catalog.database.name }}: {{ doc.catalog.tables.length }} tables</p>
        <ul><li v-for="id in tableIds" :key="id"><a href="#" :class="{ current: state.t === id }" @click.prevent="focus(id)">{{ id }}</a></li></ul>
      </nav>
      <section class="stage">
        <FocusView v-if="state.view === 'focus'" :doc="doc" :hidden="hidden" :unfolded="unfolded" @toggle-fold="toggleFold" />
        <p v-else class="loading">Pick a table to focus.</p>
      </section>
    </template>
  </main>
</template>
<style scoped>
.temp-tables { grid-row: 1 / 4; grid-column: 1; width: 220px; overflow: auto; border-right: 1px solid var(--border); font-size: 12px; padding: 8px; box-sizing: border-box; }
.temp-tables ul { list-style: none; margin: 0; padding: 0; }
.temp-tables a { color: var(--text); text-decoration: none; display: block; padding: 2px 4px; border-radius: 4px; }
.temp-tables a.current { background: var(--accent-soft); }
.db { color: var(--text-muted); margin: 0 0 8px; }
.stage { grid-row: 1 / 4; grid-column: 2 / 4; min-width: 0; min-height: 0; }
.loading { padding: 16px; color: var(--text-muted); }
</style>
