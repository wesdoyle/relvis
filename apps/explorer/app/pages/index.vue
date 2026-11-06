<script setup lang="ts">
import { coverageLine } from '@verdant/core/browser';
import type { SearchHit } from '@verdant/core/browser';
import { resolveSelection } from '~/utils/selection';
import { nextInDirection, nearestTo, clusterNavId, CLUSTER_NAV_PREFIX, type Direction, type NavNode, type NavigableView } from '~/utils/spatialNav';
import type { Rect } from '~/utils/viewport';
import type { NoticeItem } from '~/components/Notices.vue';
// A static site opened as `…/index.html` (from disk, or a host that does not hide the file name) is the same root view;
// navigation keeps the path it was loaded under (see useViewState).
definePageMeta({ alias: ['/index.html'] });
const { doc, error, loading, mode, reload } = useSchemaDocument();
const { state, notices: urlNotices, update, focus, toMap } = useViewState();
const router = useRouter();
const fingerprint = computed(() => doc.value?.catalog.database.fingerprint ?? null);
const databaseName = computed(() => doc.value?.catalog.database.name ?? null);
const personal = usePersonalState(fingerprint, databaseName);
const { hidden, unfolded, notes, pinned, clusterNames, showHidden, railCollapsed, leftOpen, rightOpen, rightTab, dismissedSet } = personal;
const { setNote, toggleHidden, togglePinned, toggleFold, renameCluster, dismiss, restore } = personal;
const { theme, cycle: toggleTheme } = useTheme();
// H shows hidden tables (dimmed) without forgetting which ones are hidden.
const noTables = new Set<string>();
const effectiveHidden = computed(() => (showHidden.value ? noTables : hidden.value));
const dimmedTables = computed(() => (showHidden.value ? hidden.value : noTables));
const { tabs: rightTabs, selectTab } = useFindingsTab({ doc, state, update, dismissed: dismissedSet, rightTab, setRightTab: personal.setRightTab });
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
const { endpoints: pathEndpoints, paths: pathList, pathTables, pathEdges, samePartition } = usePathQuery(doc, state);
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
  // Typing replaced the current entry with one carrying `q`; take it out of that entry before the pick pushes a new one,
  // or back would return to it and reopen the palette.
  if (state.value.q !== null) update({ q: null }, { replace: true });
  const table = hit.kind === 'type' ? null : (hit.table ?? hit.id);
  if (pendingPathStart.value && table && completePath(table)) return;
  if (mods.shift) { pendingPathStart.value = table; return; }
  if (hit.kind === 'table') update({ view: 'focus', t: hit.id, sel: hit.id, c: null, q: null });
  else if (hit.kind === 'column') update({ view: 'focus', t: hit.table ?? null, sel: hit.id, c: null, q: null });
  else update({ sel: hit.id, q: null });
}
// A page loaded with `q` in the URL reopens the palette with that query once the schema is available.
let qChecked = false;
watch(doc, (d) => { if (d && !qChecked) { qChecked = true; if (state.value.q && !paletteOpen.value) openPalette(); } }, { immediate: true });

/** The canvas view on screen (its navigable nodes, whole-scene fit, centring and visible area). */
const activeView = ref<NavigableView | null>(null);
const stageEl = ref<HTMLElement | null>(null);
const within = (outer: Rect, r: Rect) => outer.x <= r.x && outer.y <= r.y && outer.x + outer.width >= r.x + r.width && outer.y + outer.height >= r.y + r.height;
/** The element of a navigable item: a table box or tile, or (map) a cluster header. */
function navEl(id: string): SVGElement | null {
  const sel = id.startsWith(CLUSTER_NAV_PREFIX) ? `[data-cluster="${CSS.escape(id.slice(CLUSTER_NAV_PREFIX.length))}"] [data-cluster-header]` : `[data-table="${CSS.escape(id)}"]`;
  return stageEl.value?.querySelector<SVGElement>(sel) ?? null;
}
/** The navigable item under keyboard focus on the canvas, if any (a tile, table box or cluster header). */
function domFocusedItem(): string | null {
  const el = document.activeElement;
  if (!(el instanceof Element) || !stageEl.value?.contains(el)) return null;
  if (el.closest('[data-cluster-header]')) { const c = el.closest('[data-cluster]')?.getAttribute('data-cluster'); return c ? clusterNavId(c) : null; }
  return el.closest('[data-table]')?.getAttribute('data-table') ?? null;
}
/**
 * Selects an item by keyboard (a table, or on the map a cluster header, which selects the cluster) and pans it into
 * view; when focus is on the canvas, focus moves with the selection.
 */
async function selectByKey(n: NavNode) {
  const moveFocus = !!stageEl.value && stageEl.value.contains(document.activeElement);
  update({ sel: n.kind === 'cluster' ? n.id.slice(CLUSTER_NAV_PREFIX.length) : n.id }, { replace: true });
  const v = activeView.value;
  const pan = v && !within(v.visibleRect, n) ? v.centerOn(n.x + n.width / 2, n.y + n.height / 2) : Promise.resolve();
  if (!moveFocus) return;
  await nextTick();
  const el = navEl(n.id);
  if (el) { el.focus(); return; }
  // An item panned in from off screen is only rendered once it is in view, after the pan.
  await pan; await nextTick();
  navEl(n.id)?.focus();
}
/** A rail pick selects the table and, on the map, pans its tile into view at the current zoom. */
function selectFromRail(id: string) {
  update({ sel: id });
  const v = activeView.value; if (state.value.view !== 'map' || !v) return;
  // Not the navigation nodes: with a cluster framed they only cover that cluster, and the pick can be in another one.
  const r = v.tableRect?.(id);
  if (r && !within(v.visibleRect, r)) void v.centerOn(r.x + r.width / 2, r.y + r.height / 2);
}
function onArrow(dir: Direction) {
  const v = activeView.value; const nodes = v?.navScene?.nodes; const d = doc.value;
  if (!v || !nodes?.length || !d) return;
  const ids = new Set(nodes.map((n) => n.id));
  const domFocus = domFocusedItem();
  let from = domFocus && ids.has(domFocus) ? domFocus : null;
  if (!from) {
    const s = resolveSelection(d, state.value.sel);
    if (s?.kind === 'table' && ids.has(s.table.id)) from = s.table.id;
    else if (s?.kind === 'cluster' && ids.has(clusterNavId(s.cluster.id))) from = clusterNavId(s.cluster.id);
    else if (state.value.view === 'focus' && state.value.t && ids.has(state.value.t)) from = state.value.t; // a column or relationship is selected
  }
  if (!from) {
    // Nothing to move from (map with nothing selected here): start at the item nearest the middle of the view.
    const r = v.visibleRect; const id = nearestTo(nodes, r.x + r.width / 2, r.y + r.height / 2);
    const n = nodes.find((x) => x.id === id); if (n) void selectByKey(n);
    return;
  }
  const next = nextInDirection(nodes, from, dir);
  const n = next ? nodes.find((x) => x.id === next) : undefined;
  if (n) void selectByKey(n);
}
useFocusRestore({ doc, state, stageEl, activeView, navEl });
function onEnter() {
  const d = doc.value; if (!d) return;
  const s = resolveSelection(d, state.value.sel);
  if (s?.kind === 'table' || s?.kind === 'column') { if (!(state.value.view === 'focus' && state.value.t === s.table.id)) focus(s.table.id); }
  else if (s?.kind === 'cluster') frameCluster(s.cluster.id);
}
function onEscape() {
  if (pendingPathStart.value) { pendingPathStart.value = null; return; }
  // vue-router records the previous in-app entry in history.state.back; without one, back would leave the explorer.
  if (window.history.state?.back) { router.back(); return; }
  if (state.value.view === 'focus') toMap();
  else if (state.value.c || state.value.sel) update({ c: null, sel: null });
}
function onDepth(delta: 1 | -1) {
  if (state.value.view !== 'focus') return;
  const d = Math.min(3, Math.max(1, state.value.d + delta)) as 1 | 2 | 3;
  if (d !== state.value.d) update({ d });
}
useKeyboard({
  arrow: onArrow, enter: onEnter, escape: onEscape, depth: onDepth,
  fit: () => activeView.value?.fit(),
  map: () => toMap(),
  toggleHidden: () => personal.setShowHidden(!showHidden.value),
  toggleAudit: () => update({ audit: !state.value.audit }),
  toggleJunction: () => update({ junction: !state.value.junction }),
  palette: () => { if (reportOpen.value) return; if (paletteOpen.value) closePalette(); else openPalette(); },
  paletteOpen: () => paletteOpen.value || reportOpen.value, // either modal owns the keyboard
});
const reportOpen = ref(false);
const openReport = () => { reportOpen.value = true; };
// Picking a linked table in the report closes it and selects that table.
function reportSelect(id: string) { reportOpen.value = false; update({ sel: id }); }

// Page notices: URL problems, unavailable storage, and the import / resume offers (each dismissible).
const offers = useStartupOffers(fingerprint, personal);
const dismissed = ref(new Set<string>());
const dismissNotice = (id: string) => { dismissed.value = new Set(dismissed.value).add(id); offers.dismiss(id); };
watch(() => personal.saveFailed.value, (failed) => { if (!failed && dismissed.value.has('save-failed')) { const n = new Set(dismissed.value); n.delete('save-failed'); dismissed.value = n; } });
const noticeItems = computed<NoticeItem[]>(() => {
  const out: NoticeItem[] = urlNotices.value.map((text) => ({ id: `url:${text}`, text }));
  if (personal.saveFailed.value) out.push({ id: 'save-failed', text: "Couldn't save changes — browser storage is full." });
  if (!personal.available) out.push({ id: 'storage', text: "Personal notes and hidden tables can't be saved in this browser." });
  out.push(...offers.notices.value);
  return out.filter((n) => !dismissed.value.has(n.id));
});
// Stored hidden ids can name tables this schema version no longer has; counts only include tables that exist.
const hiddenKnown = computed(() => new Set([...hidden.value].filter((id) => knownTables.value.has(id))));
// The strip reports what the view on screen draws (map tiles, or the focus scene); nothing while it is laid out.
const counts = computed(() => activeView.value?.counts ?? null);
const { chips, removeChip } = useChips({ state, update, hiddenKnown, showHidden, clearHidden: personal.clearHidden, setShowHidden: personal.setShowHidden });
</script>
<template>
  <main class="app">
    <ErrorPanel v-if="error" class="solo" :error="error" @retry="reload" />
    <p v-else-if="loading || !doc" class="loading solo">Loading schema…</p>
    <template v-else>
      <TopBar :doc="doc" :mode="mode" :theme="theme" :lens="state.lens" :has-findings="doc.analysis.findings.length > 0" @lens="(l) => update({ lens: l })" @open-palette="openPalette" @toggle-theme="toggleTheme" @open-report="openReport" @refresh="refresh" />
      <Panel :open="leftOpen" side="left" title="Tables" @update:open="(v: boolean) => personal.setPanel('left', v)">
        <Rail :doc="doc" :selected="state.sel" :focused="state.view === 'focus' ? state.t : null" :collapsed="railCollapsed" :cluster-names="clusterNames"
              @select="selectFromRail" @focus="focus" @frame-cluster="frameCluster" @toggle="personal.toggleRailCluster" @rename="renameCluster" />
      </Panel>
      <section ref="stageEl" class="stage" tabindex="-1" aria-label="Diagram">
        <div v-if="refreshError" class="banner" role="alert"><span>{{ refreshError }}</span><button type="button" aria-label="Dismiss" @click="refreshError = null">×</button></div>
        <Notices :items="noticeItems" @dismiss="dismissNotice" />
        <MapView v-if="state.view === 'map'" ref="activeView" :doc="doc" :hidden="effectiveHidden" :dimmed-tables="dimmedTables" :cluster-names="clusterNames" :lens="state.lens" :dismissed="dismissedSet" />
        <FocusView v-else ref="activeView" :doc="doc" :hidden="effectiveHidden" :dimmed-tables="dimmedTables" :unfolded="unfolded" :pinned="pinned" :path-tables="pathTables" :path-edges="pathEdges" :lens="state.lens" :dismissed="dismissedSet" @toggle-fold="toggleFold" />
      </section>
      <Panel :open="rightOpen" side="right" title="Details" :tabs="rightTabs" :active-tab="rightTab" @update:open="(v: boolean) => personal.setPanel('right', v)" @update:active-tab="selectTab">
        <FindingsPanel v-if="rightTab === 'findings'" :doc="doc" :dismissed="dismissedSet" :cluster-names="clusterNames"
                       @focus="focus" @select="(id) => update({ sel: id })" @dismiss="dismiss" @restore="restore" />
        <div v-else class="right-stack">
          <p v-if="pendingPathStart" class="path-hint" role="status">
            Finding a path from <code>{{ pendingPathStart }}</code>. Pick the destination table — search with ⌘K/Ctrl K or click a table.
            <button type="button" @click="pendingPathStart = null">Cancel</button>
          </p>
          <PathPanel v-if="state.path && pathEndpoints" :endpoints="pathEndpoints" :paths="pathList" :pi="state.pi" :audit="state.audit" :known="knownTables" :same-partition="samePartition" :hidden="hiddenKnown" :picked="state.path"
                     @choose="(i) => update({ pi: i })" @show="showPath" @clear="update({ path: null, pi: 0 })" @focus="focus" @enable-audit="update({ audit: true })" />
          <Inspector :doc="doc" :cluster-names="clusterNames" :sel="state.sel" :notes="notes" :hidden-tables="hidden" :pinned="pinned" :lens="state.lens" :dismissed="dismissedSet"
                     @dismiss="dismiss" @restore="restore"
                     @focus="focus" @select="(id) => update({ sel: id })" @note="setNote" @toggle-hidden="toggleHidden"
                     @toggle-pinned="togglePinned" @start-path="(id) => (pendingPathStart = id)" />
        </div>
      </Panel>
      <Palette :doc="doc" :open="paletteOpen" :initial-query="paletteSeed" @close="closePalette" @pick="pickHit" @query="onPaletteQuery" />
      <ReportPanel :doc="doc" :open="reportOpen" @close="reportOpen = false" @select="reportSelect" />
      <StatusStrip :counts="counts" :chips="chips" :coverage="state.lens === 'cleanup' ? coverageLine(doc) : null" @remove-chip="removeChip" />
    </template>
  </main>
</template>
<style scoped>
.path-hint { margin: 4px 12px 8px; padding: 6px 8px; font-size: 12px; border: 1px solid var(--accent); border-radius: 6px; background: var(--accent-soft); color: var(--text); }
.path-hint code { font-size: 11px; overflow-wrap: anywhere; }
.path-hint button { font: inherit; font-size: 12px; margin-left: 4px; padding: 0 6px; border: 1px solid var(--border); border-radius: 4px; background: var(--surface); color: var(--text); cursor: pointer; }
.stage { grid-row: 2; grid-column: 2; min-width: 0; min-height: 0; position: relative; overflow: hidden; }
.stage:focus { outline: none; }
/* The canvas covers the whole stage, so the ring is drawn on top of it rather than as an outline underneath. */
.stage:focus-visible::after { content: ''; position: absolute; inset: 0; border: 2px solid var(--accent); pointer-events: none; z-index: 6; }
.banner { position: absolute; top: 8px; left: 8px; right: 8px; z-index: 5; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 10px; background: var(--surface); border: 1px solid var(--warn); border-radius: 8px; color: var(--warn); font-size: 13px; }
.banner button { background: none; border: 0; color: inherit; font: inherit; cursor: pointer; padding: 0 4px; border-radius: 4px; }
.banner button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.solo { grid-row: 1 / 4; grid-column: 1 / 4; }
.loading { padding: 16px; color: var(--text-muted); }
</style>
