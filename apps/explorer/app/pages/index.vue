<script setup lang="ts">
import type { SearchHit } from '~/utils/searchIndex';
import { resolveSelection } from '~/utils/selection';
const { doc, error, loading, mode, reload } = useSchemaDocument();
const { state, update, focus } = useViewState();
// Placeholders until personal state moves to localStorage; replaced (not mutated) so watchers see changes.
const hidden = ref(new Set<string>());
const unfolded = ref(new Set<string>());
const notes = ref<Record<string, string>>({});
const pinned = ref(new Set<string>());
function setNote(id: string, text: string) { const next = { ...notes.value }; if (text) next[id] = text; else delete next[id]; notes.value = next; }
const flip = (s: Set<string>, id: string) => { const next = new Set(s); if (next.has(id)) next.delete(id); else next.add(id); return next; };
function toggleHidden(id: string) { hidden.value = flip(hidden.value, id); }
function togglePinned(id: string) { pinned.value = flip(pinned.value, id); }
function toggleFold(id: string) { const next = new Set(unfolded.value); if (next.has(id)) next.delete(id); else next.add(id); unfolded.value = next; }

const leftOpen = ref(true);
const rightOpen = ref(true);
const railCollapsed = ref(new Set<string>());
function toggleCluster(id: string) { const next = new Set(railCollapsed.value); if (next.has(id)) next.delete(id); else next.add(id); railCollapsed.value = next; }
const frameCluster = (id: string) => update({ view: 'map', t: null, c: id });

const refreshError = ref<string | null>(null);
async function refresh() {
  try {
    const res = await fetch('/api/schema/refresh', { method: 'POST' });
    if (!res.ok) { refreshError.value = `Refresh failed: ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`; return; }
  } catch (e) { refreshError.value = `Refresh failed: ${(e as Error).message}`; return; }
  refreshError.value = null;
  await reload();
}
const paletteOpen = ref(false);
const paletteSeed = ref('');
// The inspector's "Find path from here…" or Shift-Enter in the palette records a start; the next table pick completes the path.
const pendingPathStart = ref<string | null>(null);
const { endpoints: pathEndpoints, paths: pathList, pathTables, pathEdges } = usePathQuery(doc, state);
const knownTables = computed(() => new Set(doc.value?.catalog.tables.map((t) => t.id) ?? []));
function completePath(picked: string) {
  const start = pendingPathStart.value;
  if (!start || picked === start || !knownTables.value.has(picked)) return false;
  pendingPathStart.value = null;
  update({ path: [start, picked], pi: 0, q: null });
  return true;
}
// Rail and canvas picks arrive as a selection change; a column selection counts as its table.
watch(() => state.value.sel, (sel) => {
  if (!pendingPathStart.value || !doc.value || !sel) return;
  const s = resolveSelection(doc.value, sel);
  if (s?.kind === 'table' || s?.kind === 'column') completePath(s.table.id);
});
function showPath() {
  const p = state.value.path; const c = pathList.value[Math.min(state.value.pi, pathList.value.length - 1)];
  if (!p || !c || !pathEndpoints.value) return;
  update({ view: 'focus', t: pathEndpoints.value[0], c: null, d: Math.min(3, c.length) as 1 | 2 | 3 });
}
function openPalette() { paletteSeed.value = state.value.q ?? ''; paletteOpen.value = true; }
function closePalette() { if (!paletteOpen.value) return; paletteOpen.value = false; if (state.value.q !== null) update({ q: null }, { replace: true }); }
function onPaletteQuery(q: string) { update({ q: q || null }, { replace: true }); }
function pickHit(hit: SearchHit, mods: { shift: boolean }) {
  paletteOpen.value = false;
  const table = hit.kind === 'type' ? null : (hit.table ?? hit.id);
  if (pendingPathStart.value && table && completePath(table)) return;
  if (mods.shift) {
    pendingPathStart.value = table;
    update({ q: null }, { replace: true });
    return;
  }
  if (hit.kind === 'table') update({ view: 'focus', t: hit.id, sel: hit.id, c: null, q: null });
  else if (hit.kind === 'column') update({ view: 'focus', t: hit.table ?? null, sel: hit.id, c: null, q: null });
  else update({ sel: hit.id, q: null });
}
// Temporary global binding; the keyboard task replaces it.
function onKeydown(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (e.repeat) return;
    if (paletteOpen.value) closePalette(); else openPalette();
  } else if (e.key === 'Escape' && pendingPathStart.value && !paletteOpen.value) pendingPathStart.value = null;
}
// A page loaded with `q` in the URL reopens the palette with that query once the schema is available.
let qChecked = false;
watch(doc, (d) => { if (d && !qChecked) { qChecked = true; if (state.value.q && !paletteOpen.value) openPalette(); } }, { immediate: true });
onMounted(() => window.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));
// Later tasks wire these up.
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
  if (hidden.value.size) out.push({ key: 'hidden', label: `${hidden.value.size} ${hidden.value.size === 1 ? 'table' : 'tables'} hidden` });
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
        <div v-if="refreshError" class="banner" role="alert"><span>{{ refreshError }}</span><button type="button" aria-label="Dismiss" @click="refreshError = null">×</button></div>
        <MapView v-if="state.view === 'map'" :doc="doc" />
        <FocusView v-else :doc="doc" :hidden="hidden" :unfolded="unfolded" :path-tables="pathTables" :path-edges="pathEdges" @toggle-fold="toggleFold" />
      </section>
      <Panel v-model:open="rightOpen" side="right" title="Inspector">
        <div class="right-stack">
          <p v-if="pendingPathStart" class="path-hint" role="status">
            Finding a path from <code>{{ pendingPathStart }}</code>. Pick the destination table — search with ⌘K/Ctrl K or click a table.
            <button type="button" @click="pendingPathStart = null">Cancel</button>
          </p>
          <PathPanel v-if="state.path && pathEndpoints" :endpoints="pathEndpoints" :paths="pathList" :pi="state.pi" :audit="state.audit" :known="knownTables"
                     @choose="(i) => update({ pi: i })" @show="showPath" @clear="update({ path: null, pi: 0 })" @focus="focus" @enable-audit="update({ audit: true })" />
          <Inspector :doc="doc" :sel="state.sel" :notes="notes" :hidden-tables="hidden" :pinned="pinned"
                     @focus="focus" @select="(id) => update({ sel: id })" @note="setNote" @toggle-hidden="toggleHidden"
                     @toggle-pinned="togglePinned" @start-path="(id) => (pendingPathStart = id)" />
        </div>
      </Panel>
      <Palette :doc="doc" :open="paletteOpen" :initial-query="paletteSeed" @close="closePalette" @pick="pickHit" @query="onPaletteQuery" />
      <StatusStrip :shown="shownIds.size" :hidden="hidden.size" :edges="edgeCount" :chips="chips" @remove-chip="removeChip" />
    </template>
  </main>
</template>
<style scoped>
.path-hint { margin: 4px 12px 8px; padding: 6px 8px; font-size: 12px; border: 1px solid var(--accent); border-radius: 6px; background: var(--accent-soft); color: var(--text); }
.path-hint code { font-size: 11px; overflow-wrap: anywhere; }
.path-hint button { font: inherit; font-size: 12px; margin-left: 4px; padding: 0 6px; border: 1px solid var(--border); border-radius: 4px; background: var(--surface); color: var(--text); cursor: pointer; }
.stage { grid-row: 2; grid-column: 2; min-width: 0; min-height: 0; position: relative; overflow: hidden; }
.banner { position: absolute; top: 8px; left: 8px; right: 8px; z-index: 5; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 10px; background: var(--surface); border: 1px solid var(--warn); border-radius: 8px; color: var(--warn); font-size: 13px; }
.banner button { background: none; border: 0; color: inherit; font: inherit; cursor: pointer; padding: 0 4px; border-radius: 4px; }
.banner button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.solo { grid-row: 1 / 4; grid-column: 1 / 4; }
.loading { padding: 16px; color: var(--text-muted); }
</style>
