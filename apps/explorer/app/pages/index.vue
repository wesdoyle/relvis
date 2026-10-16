<script setup lang="ts">
const { doc, error, loading, mode, reload } = useSchemaDocument();
const { state, update, focus } = useViewState();
// Placeholders until personal state moves to localStorage; replaced (not mutated) so watchers see changes.
const hidden = ref(new Set<string>());
const unfolded = ref(new Set<string>());
function toggleFold(id: string) { const next = new Set(unfolded.value); if (next.has(id)) next.delete(id); else next.add(id); unfolded.value = next; }

const leftOpen = ref(true);
const rightOpen = ref(true);
const railCollapsed = ref(new Set<string>());
function toggleCluster(id: string) { const next = new Set(railCollapsed.value); if (next.has(id)) next.delete(id); else next.add(id); railCollapsed.value = next; }
const frameCluster = (id: string) => update({ view: 'map', t: null, c: id });

async function refresh() {
  try { await fetch('/api/schema/refresh', { method: 'POST' }); } catch (e) { console.debug('refresh failed', e); }
  await reload();
}
// Later tasks wire these up.
const openPalette = () => console.debug('open-palette');
const toggleTheme = () => console.debug('toggle-theme');
const openReport = () => console.debug('open-report');

const shownIds = computed(() => {
  const ids = new Set<string>();
  for (const t of doc.value?.catalog.tables ?? []) {
    if (hidden.value.has(t.id)) continue;
    if (!state.value.views && (t.kind === 'view' || t.kind === 'materialized_view')) continue;
    ids.add(t.id);
  }
  return ids;
});
const edgeCount = computed(() => (doc.value?.analysis.relationships ?? []).filter((r) => shownIds.value.has(r.from) && shownIds.value.has(r.to) && (state.value.audit || !r.audit)).length);
const chips = computed(() => {
  const out: Array<{ key: string; label: string }> = [];
  if (!state.value.audit) out.push({ key: 'audit', label: 'audit edges hidden' });
  if (state.value.junction) out.push({ key: 'junction', label: 'junctions collapsed' });
  if (state.value.views) out.push({ key: 'views', label: 'views shown' });
  if (hidden.value.size) out.push({ key: 'hidden', label: `${hidden.value.size} tables hidden` });
  return out;
});
function removeChip(key: string) {
  if (key === 'audit') update({ audit: true });
  else if (key === 'junction') update({ junction: false });
  else if (key === 'views') update({ views: false });
  else if (key === 'hidden') hidden.value = new Set();
}
</script>
<template>
  <main class="app">
    <ErrorPanel v-if="error" class="solo" :error="error" @retry="reload" />
    <p v-else-if="loading || !doc" class="loading solo">Loading schema…</p>
    <template v-else>
      <TopBar :doc="doc" :mode="mode" @open-palette="openPalette" @toggle-theme="toggleTheme" @open-report="openReport" @refresh="refresh" />
      <Panel v-model:open="leftOpen" side="left" title="Tables">
        <Rail :doc="doc" :selected="state.sel" :focused="state.view === 'focus' ? state.t : null" :collapsed="railCollapsed"
              @select="(id) => update({ sel: id })" @focus="focus" @frame-cluster="frameCluster" @toggle="toggleCluster" />
      </Panel>
      <section class="stage">
        <MapView v-if="state.view === 'map'" :doc="doc" />
        <FocusView v-else :doc="doc" :hidden="hidden" :unfolded="unfolded" @toggle-fold="toggleFold" />
      </section>
      <Panel v-model:open="rightOpen" side="right" title="Inspector">
        <p class="placeholder">Select a table, column or relationship.</p>
      </Panel>
      <StatusStrip :shown="shownIds.size" :hidden="hidden.size" :edges="edgeCount" :chips="chips" @remove-chip="removeChip" />
    </template>
  </main>
</template>
<style scoped>
.stage { grid-row: 2; grid-column: 2; min-width: 0; min-height: 0; position: relative; overflow: hidden; }
.solo { grid-row: 1 / 4; grid-column: 1 / 4; }
.loading { padding: 16px; color: var(--text-muted); }
.placeholder { margin: 0; padding: 12px; color: var(--text-muted); font-size: 13px; }
</style>
