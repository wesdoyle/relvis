# verdant Explorer Interaction and Delivery Implementation Plan (Plan 2b)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish the explorer: app shell (top bar, rail, inspector, status strip), command palette search, inspector details, find-path, keyboard navigation, minimap, personal state in localStorage, theme, extraction report, the `verdant build`/`serve` commands, and the Playwright end-to-end and performance suite on the generated static site.

**Architecture:** Everything builds on Plan 2a's components and composables. Search is a precomputed in-memory index over the document. Personal state is a single JSON blob per schema fingerprint in localStorage behind a try/catch wrapper. `verdant build` copies `schema.json` into the explorer's `public/`, runs `nuxt generate`, and copies `.output/public` to the requested directory. Playwright drives the generated site served by a static file server.

**Tech Stack:** As Plan 2a, plus `@playwright/test` 1.64, `fuzzysort` for ranking, `sirv-cli` (dev dependency) to serve `dist/` in tests.

**Spec:** `docs/superpowers/specs/2026-10-15-verdant-design.md`

**Prerequisite:** Plan 2a complete.

## Global Constraints

- All view state in URL query parameters; personal state in localStorage keyed by the catalog fingerprint, wrapped so the page works without storage. (spec §9.3, §9.4)
- Nothing is sent anywhere from the page. (spec §9.4)
- Performance budgets on `synthetic-500.json`: map first paint under 1 s, depth-2 focus layout under 300 ms, pan at 60 fps. (spec §12)
- Keyboard: arrows move selection, Enter focuses, Esc back, +/- depth, F fit, M map, H hidden, A audit, J junction, Cmd/Ctrl-K palette. (spec §9.2)
- Find path: up to 5 shortest FK paths, audit excluded by default. (spec §9.2)
- No machine-specific paths. No company schema committed.

## Review Focus

1. Typing a query that matches thousands of columns in the synthetic fixture must keep the palette responsive: results are capped at 50 and ranking runs over a precomputed index, not the document. Test in Task 2.
2. localStorage quota errors or a `SecurityError` from a sandboxed iframe must not break the page: every read and write is guarded and the UI shows a one-time "personal state unavailable" notice. Test in Task 6.
3. A personal note containing `<script>` must render as text, never HTML. Test in Task 3 (inspector renders notes with interpolation, test asserts the literal string appears and no script element exists).
4. Pressing arrow keys while typing in the palette or the note field must edit text, not move the diagram selection. Test in Task 5.
5. `verdant build` run twice into the same output directory must replace stale assets rather than accumulate hashed bundles. Test in Task 8.

---

### Task 1: App shell

**Files:**
- Create: `apps/explorer/app/components/TopBar.vue`, `apps/explorer/app/components/Rail.vue`, `apps/explorer/app/components/StatusStrip.vue`, `apps/explorer/app/components/Panel.vue`
- Modify: `apps/explorer/app/pages/index.vue`, `apps/explorer/app/assets/css/main.css`
- Test: `apps/explorer/test/Rail.test.ts`

**Interfaces:**
- `TopBar` props: `doc`, `mode`; emits `open-palette`, `toggle-theme`, `open-report`, `refresh` (live only). Shows database name, extraction time (relative), mode badge, warning count.
- `Rail` props: `doc`, `selected: string|null`, `focused: string|null`, `collapsed: Set<string>`; emits `select(id)`, `focus(id)`, `frame-cluster(id)`, `toggle(clusterId)`. Renders a cluster tree with counts and kind glyphs; the focused table's row is marked.
- `StatusStrip` props: `shown`, `hidden`, `edges`, `chips: Array<{ key; label }>`; emits `remove-chip(key)`.
- `Panel` is a collapsible side container with a title and a collapse button; props `side: 'left'|'right'`, `open: boolean`; emits `update:open`.

- [ ] **Step 1: Test the rail**

```ts
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { parseDocument } from '@verdant/core';
import Rail from '../app/components/Rail.vue';
const doc = parseDocument(JSON.parse(readFileSync(new URL('../../../packages/core/fixtures/tiny.json', import.meta.url), 'utf8')));

describe('Rail', () => {
  it('lists clusters with counts and tables with kind glyphs', async () => {
    const w = mount(Rail, { props: { doc, selected: null, focused: 'app.users', collapsed: new Set() } });
    expect(w.text()).toContain('app'); expect(w.text()).toContain('7');
    expect(w.find('[data-table="app.open_tasks"] .kind').text()).toBe('◇');
    expect(w.find('[data-table="app.users"]').classes()).toContain('focused');
    await w.find('[data-table="app.teams"]').trigger('click'); expect(w.emitted('select')?.[0]).toEqual(['app.teams']);
    await w.find('[data-table="app.teams"]').trigger('dblclick'); expect(w.emitted('focus')?.[0]).toEqual(['app.teams']);
  });
  it('collapsed clusters hide their tables', () => {
    const w = mount(Rail, { props: { doc, selected: null, focused: null, collapsed: new Set(['app']) } });
    expect(w.find('[data-table="app.users"]').exists()).toBe(false);
  });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`Rail.vue`:
```vue
<script setup lang="ts">
import type { SchemaDocument } from '@verdant/core';
import { clusterHue } from '~/utils/palette';
const props = defineProps<{ doc: SchemaDocument; selected: string | null; focused: string | null; collapsed: Set<string> }>();
defineEmits<{ select: [id: string]; focus: [id: string]; frameCluster: [id: string]; toggle: [id: string] }>();
const GLYPH: Record<string, string> = { view: '◇', materialized_view: '◈', partitioned: '▤', partition: '▣', foreign: '⇄', table: '' };
const tables = computed(() => new Map(props.doc.catalog.tables.map((t) => [t.id, t])));
const clusterIds = computed(() => props.doc.analysis.clusters.map((c) => c.id));
const groups = computed(() => props.doc.analysis.clusters.map((c) => ({ ...c, rows: [...c.tables].sort((a, b) => (props.doc.analysis.importance[b] ?? 0) - (props.doc.analysis.importance[a] ?? 0) || a.localeCompare(b)).map((id) => tables.value.get(id)!).filter(Boolean) })));
</script>
<template>
  <nav class="rail" aria-label="Clusters and tables">
    <section v-for="c in groups" :key="c.id" class="cluster">
      <header>
        <button class="chev" :aria-expanded="!collapsed.has(c.id)" @click="$emit('toggle', c.id)">{{ collapsed.has(c.id) ? '▸' : '▾' }}</button>
        <span class="swatch" :style="{ background: clusterHue(c.id, clusterIds) }" />
        <button class="name" @click="$emit('frameCluster', c.id)">{{ c.name }}</button>
        <span class="count">{{ c.rows.length }}</span>
      </header>
      <ul v-if="!collapsed.has(c.id)">
        <li v-for="t in c.rows" :key="t.id" :data-table="t.id" :class="{ selected: selected === t.id, focused: focused === t.id }" @click="$emit('select', t.id)" @dblclick="$emit('focus', t.id)">
          <span class="kind">{{ GLYPH[t.kind] }}</span><span class="tname">{{ t.name }}</span>
        </li>
      </ul>
    </section>
  </nav>
</template>
<style scoped>
.rail { overflow: auto; height: 100%; padding: 8px 0; font-size: 13px; }
header { display: flex; align-items: center; gap: 6px; padding: 4px 10px; position: sticky; top: 0; background: var(--surface); }
.chev, .name { background: none; border: 0; color: inherit; cursor: pointer; font: inherit; padding: 0; } .name { font-weight: 600; }
.swatch { width: 8px; height: 8px; border-radius: 2px; } .count { margin-left: auto; color: var(--text-muted); font-size: 11px; }
ul { list-style: none; margin: 0; padding: 0 0 6px; }
li { display: flex; gap: 6px; padding: 2px 10px 2px 28px; cursor: pointer; white-space: nowrap; }
li:hover, li.selected { background: var(--accent-soft); } li.focused .tname { font-weight: 600; color: var(--accent); }
.kind { width: 12px; color: var(--text-muted); }
</style>
```

`TopBar.vue`:
```vue
<script setup lang="ts">
import type { SchemaDocument } from '@verdant/core';
const props = defineProps<{ doc: SchemaDocument; mode: 'static' | 'live' }>();
defineEmits<{ openPalette: []; toggleTheme: []; openReport: []; refresh: [] }>();
const when = computed(() => { const ms = Date.now() - Date.parse(props.doc.catalog.database.extractedAt); const h = Math.round(ms / 3.6e6); return h < 1 ? 'just now' : h < 48 ? `${h} h ago` : `${Math.round(h / 24)} d ago`; });
</script>
<template>
  <header class="topbar">
    <span class="brand">verdant</span>
    <span class="db">{{ doc.catalog.database.name }}</span>
    <span class="badge" :class="mode">{{ mode }}</span>
    <span class="muted">extracted {{ when }}</span>
    <button class="search" @click="$emit('openPalette')">Search tables, columns, comments… <kbd>⌘K</kbd></button>
    <button v-if="doc.catalog.extraction.warnings.length" class="warn" @click="$emit('openReport')">⚠ {{ doc.catalog.extraction.warnings.length }}</button>
    <button v-if="mode === 'live'" @click="$emit('refresh')" title="Re-read the database">↻</button>
    <button @click="$emit('toggleTheme')" title="Toggle theme">◐</button>
  </header>
</template>
<style scoped>
.topbar { grid-column: 1 / -1; display: flex; align-items: center; gap: 12px; padding: 6px 12px; border-bottom: 1px solid var(--border); background: var(--surface); }
.brand { font-weight: 700; letter-spacing: 0.02em; } .db { font-family: var(--font-mono); } .muted { color: var(--text-muted); font-size: 12px; }
.badge { font-size: 10px; text-transform: uppercase; padding: 1px 6px; border-radius: 4px; background: var(--accent-soft); }
.search { margin-left: auto; min-width: 20rem; text-align: left; padding: 5px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--text-muted); cursor: pointer; }
kbd { float: right; font-size: 11px; } button { font: inherit; color: inherit; background: none; border: 0; cursor: pointer; }
.warn { color: #b7791f; }
</style>
```

`StatusStrip.vue`:
```vue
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
.status { grid-column: 1 / -1; display: flex; gap: 8px; align-items: center; padding: 4px 12px; border-top: 1px solid var(--border); background: var(--surface); font-size: 12px; color: var(--text-muted); }
.chip { background: var(--accent-soft); color: var(--text); border-radius: 10px; padding: 1px 8px; } .chip button { border: 0; background: none; cursor: pointer; }
</style>
```

`Panel.vue`:
```vue
<script setup lang="ts">
defineProps<{ side: 'left' | 'right'; open: boolean; title: string }>();
defineEmits<{ 'update:open': [v: boolean] }>();
</script>
<template>
  <aside class="panel" :class="[side, { open }]">
    <button class="toggle" :aria-label="open ? `Collapse ${title}` : `Expand ${title}`" @click="$emit('update:open', !open)">{{ open ? (side === 'left' ? '‹' : '›') : (side === 'left' ? '›' : '‹') }}</button>
    <div v-if="open" class="content"><slot /></div>
  </aside>
</template>
<style scoped>
.panel { position: relative; background: var(--surface); border-color: var(--border); width: 16px; transition: width 150ms; }
.panel.open { width: 280px; } .panel.right.open { width: 360px; }
.panel.left { border-right: 1px solid; } .panel.right { border-left: 1px solid; }
.toggle { position: absolute; top: 8px; z-index: 1; width: 16px; height: 24px; border: 0; background: var(--border); cursor: pointer; }
.left .toggle { right: -1px; } .right .toggle { left: -1px; }
.content { height: 100%; overflow: auto; }
</style>
```

`index.vue` now composes: `TopBar` (row 1), `Panel left` with `Rail`, the view (`MapView`/`FocusView`), `Panel right` with `Inspector` (Task 3, stub as empty until then), `StatusStrip` (row 3). Chips come from state: `audit=0` → "audit edges hidden", `junction=1` → "junctions collapsed", `views=0` → "views hidden", plus `hidden.size` → "N tables hidden". Chip removal calls `update({...})` or clears hidden.

- [ ] **Step 4: Run tests and dev; commit**

```bash
git add apps/explorer && git commit -m "feat(explorer): app shell with rail, top bar, panels and status strip"
```

---

### Task 2: Search index and command palette

**Files:**
- Create: `apps/explorer/app/utils/searchIndex.ts`, `apps/explorer/app/components/Palette.vue`
- Test: `apps/explorer/test/searchIndex.test.ts`, `apps/explorer/test/Palette.test.ts`

**Interfaces:**
- `buildSearchIndex(doc): SearchIndex`; `search(index, query, limit = 50): SearchHit[]` where `SearchHit = { kind: 'table' | 'column' | 'type'; id: string /* table id, "table.column", or type id */; table?: string; label: string; detail: string; score: number }`. Query syntax: `col:` restricts to columns, `type:` searches column types, `schema.table` and `table.column` forms match exactly first. Ranking: fuzzysort score over `label`, then comment text, tie-break by importance.
- `Palette.vue` props: `doc`, `open`, `initialQuery`; emits `close`, `pick(hit, modifiers: { shift: boolean })`. Up/Down move, Enter picks, Shift-Enter picks with `shift: true`, Esc closes. Writes the query to the URL `q` param while open (replace, not push).

- [ ] **Step 1: Tests**

`searchIndex.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument } from '@verdant/core';
import { buildSearchIndex, search } from '../app/utils/searchIndex';
const tiny = parseDocument(JSON.parse(readFileSync(new URL('../../../packages/core/fixtures/tiny.json', import.meta.url), 'utf8')));
const big = parseDocument(JSON.parse(readFileSync(new URL('../../../packages/core/fixtures/synthetic-500.json', import.meta.url), 'utf8')));

describe('search', () => {
  const idx = buildSearchIndex(tiny);
  it('ranks an exact table name first', () => { expect(search(idx, 'users')[0]).toMatchObject({ kind: 'table', id: 'app.users' }); });
  it('matches comments', () => { expect(search(idx, 'log in')[0]?.id).toBe('app.users'); });
  it('col: restricts to columns and table.column matches exactly', () => {
    expect(search(idx, 'col:email')[0]).toMatchObject({ kind: 'column', id: 'app.users.email' });
    expect(search(idx, 'users.email')[0]?.id).toBe('app.users.email');
  });
  it('type: searches column types', () => { expect(search(idx, 'type:numeric').every((h) => h.kind === 'column')).toBe(true); expect(search(idx, 'type:numeric')[0]?.id).toBe('app.projects.budget'); });
  it('caps results and stays fast on the big fixture (Review Focus 1)', () => {
    const bidx = buildSearchIndex(big);
    const t0 = performance.now(); const hits = search(bidx, 'id'); const ms = performance.now() - t0;
    expect(hits.length).toBe(50); expect(ms).toBeLessThan(150);
  });
});
```

`Palette.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { parseDocument } from '@verdant/core';
import Palette from '../app/components/Palette.vue';
const doc = parseDocument(JSON.parse(readFileSync(new URL('../../../packages/core/fixtures/tiny.json', import.meta.url), 'utf8')));

describe('Palette', () => {
  it('types, navigates with arrows, picks with Enter and Shift-Enter, closes with Esc', async () => {
    const w = mount(Palette, { props: { doc, open: true, initialQuery: '' }, global: { stubs: { ClientOnly: false } } });
    const input = w.find('input'); await input.setValue('te');
    expect(w.findAll('[data-hit]').length).toBeGreaterThan(1);
    await input.trigger('keydown', { key: 'ArrowDown' }); await input.trigger('keydown', { key: 'Enter' });
    expect(w.emitted('pick')?.[0]?.[1]).toEqual({ shift: false });
    await input.trigger('keydown', { key: 'Enter', shiftKey: true });
    expect(w.emitted('pick')?.[1]?.[1]).toEqual({ shift: true });
    await input.trigger('keydown', { key: 'Escape' }); expect(w.emitted('close')).toBeTruthy();
  });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`searchIndex.ts`:
```ts
import fuzzysort from 'fuzzysort';
import type { SchemaDocument } from '@verdant/core';
export interface SearchHit { kind: 'table' | 'column' | 'type'; id: string; table?: string; label: string; detail: string; score: number }
interface Entry { kind: SearchHit['kind']; id: string; table?: string; label: string; detail: string; comment: string; type: string; importance: number; prepared: Fuzzysort.Prepared }
export interface SearchIndex { entries: Entry[] }

export function buildSearchIndex(doc: SchemaDocument): SearchIndex {
  const imp = doc.analysis.importance; const entries: Entry[] = [];
  for (const t of doc.catalog.tables) entries.push({ kind: 'table', id: t.id, label: t.id, detail: t.comment ?? t.kind, comment: t.comment ?? '', type: '', importance: imp[t.id] ?? 0, prepared: fuzzysort.prepare(t.id) });
  for (const c of doc.catalog.columns) entries.push({ kind: 'column', id: `${c.table}.${c.name}`, table: c.table, label: `${c.table}.${c.name}`, detail: `${c.type}${c.comment ? ' — ' + c.comment : ''}`, comment: c.comment ?? '', type: c.type, importance: imp[c.table] ?? 0, prepared: fuzzysort.prepare(`${c.table}.${c.name}`) });
  for (const t of doc.catalog.types) entries.push({ kind: 'type', id: t.id, label: t.id, detail: t.kind + (t.labels ? ': ' + t.labels.join(', ') : ''), comment: t.comment ?? '', type: '', importance: 0, prepared: fuzzysort.prepare(t.id) });
  return { entries };
}

export function search(index: SearchIndex, raw: string, limit = 50): SearchHit[] {
  let q = raw.trim(); if (!q) return [];
  let pool = index.entries; let byType = false;
  if (q.startsWith('col:')) { q = q.slice(4).trim(); pool = pool.filter((e) => e.kind === 'column'); }
  else if (q.startsWith('type:')) { q = q.slice(5).trim(); pool = pool.filter((e) => e.kind === 'column'); byType = true; }
  if (!q) return [];
  const ql = q.toLowerCase();
  const exact = pool.filter((e) => (byType ? e.type.toLowerCase() : e.label.toLowerCase()) === ql || (!byType && e.label.toLowerCase().endsWith('.' + ql)));
  const res = byType
    ? pool.filter((e) => e.type.toLowerCase().includes(ql)).map((e) => ({ e, s: 0 }))
    : fuzzysort.go(q, pool, { key: 'prepared', limit: limit * 4, threshold: -5000 }).map((r) => ({ e: r.obj, s: r.score }));
  const commentHits = byType ? [] : pool.filter((e) => e.comment && e.comment.toLowerCase().includes(ql)).map((e) => ({ e, s: -2000 }));
  const seen = new Set<string>(); const out: SearchHit[] = [];
  for (const { e, s } of [...exact.map((e) => ({ e, s: 10_000 })), ...res, ...commentHits].sort((a, b) => b.s - a.s || b.e.importance - a.e.importance || a.e.label.localeCompare(b.e.label))) {
    if (seen.has(e.id)) continue; seen.add(e.id);
    out.push({ kind: e.kind, id: e.id, ...(e.table ? { table: e.table } : {}), label: e.label, detail: e.detail, score: s });
    if (out.length >= limit) break;
  }
  return out;
}
```

`Palette.vue`:
```vue
<script setup lang="ts">
import type { SchemaDocument } from '@verdant/core';
import { buildSearchIndex, search, type SearchHit } from '~/utils/searchIndex';
const props = defineProps<{ doc: SchemaDocument; open: boolean; initialQuery: string }>();
const emit = defineEmits<{ close: []; pick: [hit: SearchHit, mods: { shift: boolean }] }>();
const index = computed(() => buildSearchIndex(props.doc));
const q = ref(props.initialQuery); const cursor = ref(0); const input = ref<HTMLInputElement | null>(null);
const hits = computed(() => search(index.value, q.value));
watch(hits, () => { cursor.value = 0; });
watch(() => props.open, (o) => { if (o) nextTick(() => input.value?.focus()); });
function key(e: KeyboardEvent) {
  if (e.key === 'ArrowDown') { e.preventDefault(); cursor.value = Math.min(hits.value.length - 1, cursor.value + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); cursor.value = Math.max(0, cursor.value - 1); }
  else if (e.key === 'Enter') { const h = hits.value[cursor.value]; if (h) emit('pick', h, { shift: e.shiftKey }); }
  else if (e.key === 'Escape') emit('close');
}
</script>
<template>
  <div v-if="open" class="palette-backdrop" @click.self="$emit('close')">
    <div class="palette" role="dialog" aria-label="Search">
      <input ref="input" v-model="q" placeholder="table, table.column, col:name, type:jsonb, or words from comments" @keydown="key" />
      <ul>
        <li v-for="(h, i) in hits" :key="h.id" data-hit :class="{ active: i === cursor, [h.kind]: true }" @mouseenter="cursor = i" @click="emit('pick', h, { shift: false })">
          <span class="kind">{{ h.kind }}</span><span class="label mono">{{ h.label }}</span><span class="detail">{{ h.detail }}</span>
        </li>
        <li v-if="q && !hits.length" class="empty">No matches</li>
      </ul>
      <p class="help">Enter: focus · Shift-Enter: add to path · Esc: close</p>
    </div>
  </div>
</template>
<style scoped>
.palette-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.25); display: flex; justify-content: center; align-items: flex-start; padding-top: 12vh; z-index: 10; }
.palette { width: min(44rem, 92vw); background: var(--surface); border: 1px solid var(--border); border-radius: 12px; box-shadow: 0 20px 60px rgba(0,0,0,0.25); overflow: hidden; }
input { width: 100%; box-sizing: border-box; padding: 12px 14px; font: inherit; font-size: 15px; border: 0; border-bottom: 1px solid var(--border); background: transparent; color: var(--text); outline: none; }
ul { list-style: none; margin: 0; padding: 4px 0; max-height: 50vh; overflow: auto; }
li { display: grid; grid-template-columns: 4.5rem 1fr 1fr; gap: 10px; padding: 6px 14px; cursor: pointer; font-size: 13px; }
li.active { background: var(--accent-soft); } .kind { color: var(--text-muted); font-size: 11px; text-transform: uppercase; } .detail { color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.help { margin: 0; padding: 6px 14px; font-size: 11px; color: var(--text-muted); border-top: 1px solid var(--border); }
</style>
```

Wire in `index.vue`: `paletteOpen` ref; Cmd/Ctrl-K toggles (Task 5 centralizes keys); `pick` → table hit: `focus(id)`; column hit: `update({ view: 'focus', t: hit.table, sel: hit.id })`; type hit: `update({ sel: hit.id })`; with `shift`: Task 4's path flow. Add `fuzzysort` to explorer dependencies.

- [ ] **Step 4: Run, expect PASS. Commit**

```bash
git add apps/explorer && git commit -m "feat(explorer): search index and command palette"
```

---

### Task 3: Inspector

**Files:**
- Create: `apps/explorer/app/components/Inspector.vue`, `apps/explorer/app/components/InspectorTable.vue`, `apps/explorer/app/components/InspectorColumn.vue`, `apps/explorer/app/components/InspectorRelationship.vue`, `apps/explorer/app/components/InspectorCluster.vue`, `apps/explorer/app/utils/ddl.ts`, `apps/explorer/app/utils/selection.ts`
- Test: `apps/explorer/test/ddl.test.ts`, `apps/explorer/test/Inspector.test.ts`

**Interfaces:**
- `selection.ts`: `resolveSelection(doc, sel: string | null): { kind: 'table'; table } | { kind: 'column'; table; column } | { kind: 'relationship'; rel } | { kind: 'cluster'; cluster } | { kind: 'type'; type } | null` (tries table id, then `table.column`, then relationship id, cluster id, type id).
- `ddl.ts`: `tableDdl(doc, tableId): string` builds `CREATE TABLE schema.name (...)` with columns, NOT NULL, DEFAULT, PK, then `ALTER TABLE ... ADD CONSTRAINT` lines for FKs/unique/check and `CREATE INDEX` definitions from the model.
- `Inspector` props: `doc`, `sel`, `notes: Record<string,string>`, `hiddenTables: Set<string>`, `pinned: Set<string>`; emits `focus(id)`, `select(id)`, `note(id, text)`, `toggle-hidden(id)`, `toggle-pinned(id)`, `start-path(id)`.

- [ ] **Step 1: Tests**

`ddl.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument } from '@verdant/core';
import { tableDdl } from '../app/utils/ddl';
const doc = parseDocument(JSON.parse(readFileSync(new URL('../../../packages/core/fixtures/tiny.json', import.meta.url), 'utf8')));
describe('tableDdl', () => {
  it('renders columns, PK, FKs and indexes', () => {
    const d = tableDdl(doc, 'app.projects');
    expect(d).toContain('CREATE TABLE app.projects (');
    expect(d).toContain('  budget numeric(12,2)');
    expect(d).toContain('  team_id integer NOT NULL');
    expect(d).toContain('PRIMARY KEY (id)');
    expect(d).toContain('ADD CONSTRAINT projects_parent_fk FOREIGN KEY (parent_id) REFERENCES app.projects (id)');
    expect(d).toContain('CREATE UNIQUE INDEX projects_team_name_idx');
  });
});
```

`Inspector.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { parseDocument } from '@verdant/core';
import Inspector from '../app/components/Inspector.vue';
const doc = parseDocument(JSON.parse(readFileSync(new URL('../../../packages/core/fixtures/tiny.json', import.meta.url), 'utf8')));
const base = { doc, notes: {}, hiddenTables: new Set<string>(), pinned: new Set<string>() };

describe('Inspector', () => {
  it('shows table details with references in and out', async () => {
    const w = mount(Inspector, { props: { ...base, sel: 'app.users' } });
    expect(w.text()).toContain('People who can log in');
    expect(w.find('[data-ref-in="app.teams.teams_owner_fk"]').exists()).toBe(true);
    await w.find('[data-ref-in="app.teams.teams_owner_fk"]').trigger('click');
    expect(w.emitted('focus')?.[0]).toEqual(['app.teams']);
  });
  it('shows column details', () => {
    const w = mount(Inspector, { props: { ...base, sel: 'app.tasks.assignee_id' } });
    expect(w.text()).toContain('assignee_id'); expect(w.text()).toContain('nullable'); expect(w.text()).toContain('tasks_assignee_fk');
  });
  it('renders notes as text, never HTML (Review Focus 3)', () => {
    const w = mount(Inspector, { props: { ...base, sel: 'app.users', notes: { 'app.users': '<script>alert(1)</script>' } } });
    expect(w.find('script').exists()).toBe(false);
    expect((w.find('textarea').element as HTMLTextAreaElement).value).toBe('<script>alert(1)</script>');
  });
  it('relationship selection shows cardinality and actions', () => {
    const w = mount(Inspector, { props: { ...base, sel: 'app.teams.teams_created_by_fk' } });
    expect(w.text()).toContain('set null'); expect(w.text()).toContain('audit');
  });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`selection.ts`:
```ts
import type { SchemaDocument } from '@verdant/core';
export type Selection = { kind: 'table'; table: SchemaDocument['catalog']['tables'][number] } | { kind: 'column'; table: SchemaDocument['catalog']['tables'][number]; column: SchemaDocument['catalog']['columns'][number] } | { kind: 'relationship'; rel: SchemaDocument['analysis']['relationships'][number] } | { kind: 'cluster'; cluster: SchemaDocument['analysis']['clusters'][number] } | { kind: 'type'; type: SchemaDocument['catalog']['types'][number] } | null;
export function resolveSelection(doc: SchemaDocument, sel: string | null): Selection {
  if (!sel) return null;
  const table = doc.catalog.tables.find((t) => t.id === sel); if (table) return { kind: 'table', table };
  const i = sel.lastIndexOf('.');
  if (i > 0) { const tid = sel.slice(0, i), cname = sel.slice(i + 1); const t = doc.catalog.tables.find((x) => x.id === tid); const column = doc.catalog.columns.find((c) => c.table === tid && c.name === cname); if (t && column) return { kind: 'column', table: t, column }; }
  const rel = doc.analysis.relationships.find((r) => r.id === sel); if (rel) return { kind: 'relationship', rel };
  const cluster = doc.analysis.clusters.find((c) => c.id === sel); if (cluster) return { kind: 'cluster', cluster };
  const type = doc.catalog.types.find((t) => t.id === sel); if (type) return { kind: 'type', type };
  return null;
}
```

`ddl.ts`:
```ts
import type { SchemaDocument } from '@verdant/core';
export function tableDdl(doc: SchemaDocument, tableId: string): string {
  const t = doc.catalog.tables.find((x) => x.id === tableId); if (!t) return '';
  const cols = doc.catalog.columns.filter((c) => c.table === tableId).sort((a, b) => a.ordinal - b.ordinal);
  const cons = doc.catalog.constraints.filter((k) => k.table === tableId);
  const pk = cons.find((k) => k.kind === 'primary');
  const lines = cols.map((c) => `  ${c.name} ${c.type}${c.identity ? ` GENERATED ${c.identity.toUpperCase()} AS IDENTITY` : ''}${c.generated ? ` GENERATED ALWAYS AS (${c.generated}) STORED` : ''}${c.default ? ` DEFAULT ${c.default}` : ''}${c.nullable ? '' : ' NOT NULL'}`);
  if (pk) lines.push(`  CONSTRAINT ${pk.name} PRIMARY KEY (${pk.columns.join(', ')})`);
  const out = [`CREATE ${t.kind === 'view' ? 'VIEW' : t.kind === 'materialized_view' ? 'MATERIALIZED VIEW' : 'TABLE'} ${t.id} (`, lines.join(',\n'), `)${t.partitionOf ? ` PARTITION OF ${t.partitionOf} ${t.partitionBound ?? ''}` : ''};`];
  for (const k of cons) {
    if (k.kind === 'foreign' && k.references) out.push(`ALTER TABLE ${t.id} ADD CONSTRAINT ${k.name} FOREIGN KEY (${k.columns.join(', ')}) REFERENCES ${k.references.table} (${k.references.columns.join(', ')})${k.references.onDelete !== 'no action' ? ` ON DELETE ${k.references.onDelete.toUpperCase()}` : ''}${k.references.onUpdate !== 'no action' ? ` ON UPDATE ${k.references.onUpdate.toUpperCase()}` : ''};`);
    else if (k.kind === 'unique') out.push(`ALTER TABLE ${t.id} ADD CONSTRAINT ${k.name} UNIQUE (${k.columns.join(', ')});`);
    else if ((k.kind === 'check' || k.kind === 'exclusion') && k.definition) out.push(`ALTER TABLE ${t.id} ADD CONSTRAINT ${k.name} ${k.definition};`);
  }
  for (const i of doc.catalog.indexes.filter((x) => x.table === tableId && !x.primary)) out.push(`${i.definition};`);
  return out.join('\n');
}
```

`Inspector.vue` (dispatcher):
```vue
<script setup lang="ts">
import type { SchemaDocument } from '@verdant/core';
import { resolveSelection } from '~/utils/selection';
const props = defineProps<{ doc: SchemaDocument; sel: string | null; notes: Record<string, string>; hiddenTables: Set<string>; pinned: Set<string> }>();
defineEmits<{ focus: [id: string]; select: [id: string]; note: [id: string, text: string]; toggleHidden: [id: string]; togglePinned: [id: string]; startPath: [id: string] }>();
const s = computed(() => resolveSelection(props.doc, props.sel));
</script>
<template>
  <div class="inspector">
    <p v-if="!s" class="empty">Select a table, column or relationship.</p>
    <InspectorTable v-else-if="s.kind === 'table'" :doc="doc" :table="s.table" :note="notes[s.table.id] ?? ''" :hidden="hiddenTables.has(s.table.id)" :pinned="pinned.has(s.table.id)" v-on="$attrs" @focus="$emit('focus', $event)" @select="$emit('select', $event)" @note="(t) => $emit('note', s!.kind === 'table' ? s!.table.id : '', t)" @toggle-hidden="$emit('toggleHidden', s.table.id)" @toggle-pinned="$emit('togglePinned', s.table.id)" @start-path="$emit('startPath', s.table.id)" />
    <InspectorColumn v-else-if="s.kind === 'column'" :doc="doc" :table="s.table" :column="s.column" :note="notes[`${s.table.id}.${s.column.name}`] ?? ''" @focus="$emit('focus', $event)" @select="$emit('select', $event)" @note="(t) => $emit('note', `${s!.kind === 'column' ? s!.table.id + '.' + s!.column.name : ''}`, t)" />
    <InspectorRelationship v-else-if="s.kind === 'relationship'" :doc="doc" :rel="s.rel" @focus="$emit('focus', $event)" @select="$emit('select', $event)" />
    <InspectorCluster v-else-if="s.kind === 'cluster'" :doc="doc" :cluster="s.cluster" @focus="$emit('focus', $event)" @select="$emit('select', $event)" />
    <section v-else class="type"><h2 class="mono">{{ s.type.id }}</h2><p>{{ s.type.kind }}</p><ul v-if="s.type.labels"><li v-for="l in s.type.labels" :key="l" class="mono">{{ l }}</li></ul><p v-if="s.type.baseType">base: <code>{{ s.type.baseType }}</code></p><ul v-if="s.type.fields"><li v-for="f in s.type.fields" :key="f.name" class="mono">{{ f.name }} {{ f.type }}</li></ul></section>
  </div>
</template>
<style>
.inspector { padding: 12px; font-size: 13px; } .inspector h2 { font-size: 15px; margin: 0 0 4px; } .inspector h3 { font-size: 11px; text-transform: uppercase; color: var(--text-muted); margin: 14px 0 4px; letter-spacing: 0.04em; }
.inspector .empty { color: var(--text-muted); } .inspector ul { list-style: none; margin: 0; padding: 0; } .inspector li { padding: 2px 0; }
.inspector .link { cursor: pointer; color: var(--accent); } .inspector .badge { font-size: 10px; padding: 0 5px; border-radius: 4px; background: var(--accent-soft); margin-left: 4px; }
.inspector pre { font-size: 11px; background: var(--bg); padding: 8px; border-radius: 6px; overflow: auto; max-height: 16rem; }
.inspector textarea { width: 100%; box-sizing: border-box; min-height: 4rem; font: inherit; background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 6px; }
.inspector .actions { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; } .inspector .actions button { font: inherit; font-size: 12px; padding: 3px 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); color: var(--text); cursor: pointer; }
</style>
```

`InspectorTable.vue`:
```vue
<script setup lang="ts">
import type { SchemaDocument, Table } from '@verdant/core';
import { tableDdl } from '~/utils/ddl';
const props = defineProps<{ doc: SchemaDocument; table: Table; note: string; hidden: boolean; pinned: boolean }>();
defineEmits<{ focus: [id: string]; select: [id: string]; note: [text: string]; toggleHidden: []; togglePinned: []; startPath: [] }>();
const cols = computed(() => props.doc.catalog.columns.filter((c) => c.table === props.table.id).sort((a, b) => a.ordinal - b.ordinal));
const cons = computed(() => props.doc.catalog.constraints.filter((k) => k.table === props.table.id));
const pk = computed(() => new Set(cons.value.find((k) => k.kind === 'primary')?.columns ?? []));
const fkCols = computed(() => new Set(cons.value.filter((k) => k.kind === 'foreign').flatMap((k) => k.columns)));
const uniqueCols = computed(() => new Set(cons.value.filter((k) => k.kind === 'unique').flatMap((k) => k.columns)));
const idx = computed(() => props.doc.catalog.indexes.filter((i) => i.table === props.table.id));
const idxCols = computed(() => new Set(idx.value.map((i) => i.columns[0]).filter(Boolean)));
const out = computed(() => props.doc.analysis.relationships.filter((r) => r.from === props.table.id));
const inn = computed(() => props.doc.analysis.relationships.filter((r) => r.to === props.table.id));
const cluster = computed(() => props.doc.analysis.tableCluster[props.table.id]);
const hub = computed(() => props.doc.analysis.hubs.find((h) => h.table === props.table.id));
const junction = computed(() => props.doc.analysis.junctions.find((j) => j.table === props.table.id));
const children = computed(() => props.doc.catalog.tables.filter((t) => t.partitionOf === props.table.id || t.inherits.includes(props.table.id)));
const ddl = computed(() => tableDdl(props.doc, props.table.id));
const size = (b: number | null) => b === null ? null : b < 1e6 ? `${Math.round(b / 1e3)} kB` : b < 1e9 ? `${(b / 1e6).toFixed(1)} MB` : `${(b / 1e9).toFixed(2)} GB`;
</script>
<template>
  <section>
    <h2 class="mono">{{ table.id }} <span class="badge">{{ table.kind }}</span><span v-if="hub" class="badge">hub · {{ hub.inbound }} in</span><span v-if="junction" class="badge">junction</span></h2>
    <p v-if="table.comment" class="comment">{{ table.comment }}</p>
    <p class="meta"><span v-if="table.rowEstimate !== null">≈ {{ table.rowEstimate.toLocaleString() }} rows</span><span v-if="size(table.sizeBytes)"> · {{ size(table.sizeBytes) }}</span><span v-if="cluster"> · cluster <span class="link" @click="$emit('select', cluster)">{{ cluster }}</span></span></p>
    <div class="actions"><button @click="$emit('focus', table.id)">Focus</button><button @click="$emit('startPath')">Find path from here…</button><button @click="$emit('togglePinned')">{{ pinned ? 'Unpin' : 'Pin' }}</button><button @click="$emit('toggleHidden')">{{ hidden ? 'Show' : 'Hide' }}</button></div>
    <h3>Columns ({{ cols.length }})</h3>
    <ul class="cols"><li v-for="c in cols" :key="c.name" class="link mono" @click="$emit('select', `${table.id}.${c.name}`)">
      {{ c.name }} <span class="type">{{ c.type }}</span>
      <span v-if="pk.has(c.name)" class="badge">PK</span><span v-if="fkCols.has(c.name)" class="badge">FK</span><span v-if="uniqueCols.has(c.name)" class="badge">UQ</span><span v-if="idxCols.has(c.name)" class="badge">IDX</span><span v-if="!c.nullable" class="badge">NN</span><span v-if="c.default !== null" class="badge" :title="c.default">DEF</span>
    </li></ul>
    <h3>References out ({{ out.length }})</h3>
    <ul><li v-for="r in out" :key="r.id" :data-ref-out="r.id" class="link" @click="$emit('focus', r.to)">{{ r.fromColumns.join(', ') }} → <span class="mono">{{ r.to }}</span> ({{ r.toColumns.join(', ') }})<span v-if="r.audit" class="badge">audit</span></li></ul>
    <h3>Referenced by ({{ inn.length }})</h3>
    <ul><li v-for="r in inn" :key="r.id" :data-ref-in="r.id" class="link" @click="$emit('focus', r.from)"><span class="mono">{{ r.from }}</span> ({{ r.fromColumns.join(', ') }}) → {{ r.toColumns.join(', ') }}<span v-if="r.audit" class="badge">audit</span></li></ul>
    <template v-if="cons.some((k) => k.kind === 'check' || k.kind === 'unique' || k.kind === 'exclusion')"><h3>Constraints</h3><ul><li v-for="k in cons.filter((x) => x.kind !== 'primary' && x.kind !== 'foreign')" :key="k.id" class="mono">{{ k.name }}: {{ k.definition ?? `${k.kind.toUpperCase()} (${k.columns.join(', ')})` }}</li></ul></template>
    <template v-if="idx.length"><h3>Indexes ({{ idx.length }})</h3><ul><li v-for="i in idx" :key="i.id" class="mono" :title="i.definition">{{ i.name }} ({{ i.columns.join(', ') }}){{ i.unique ? ' unique' : '' }}{{ i.predicate ? ' partial' : '' }}</li></ul></template>
    <template v-if="table.partitionOf || table.inherits.length || children.length"><h3>Hierarchy</h3><ul>
      <li v-if="table.partitionOf">partition of <span class="link mono" @click="$emit('focus', table.partitionOf!)">{{ table.partitionOf }}</span> {{ table.partitionBound }}</li>
      <li v-for="p in table.inherits" :key="p">inherits <span class="link mono" @click="$emit('focus', p)">{{ p }}</span></li>
      <li v-for="c in children" :key="c.id"><span class="link mono" @click="$emit('focus', c.id)">{{ c.id }}</span> ({{ c.kind }})</li>
    </ul></template>
    <h3>Your note</h3>
    <textarea :value="note" placeholder="Private note, stored in this browser only" @input="$emit('note', ($event.target as HTMLTextAreaElement).value)" />
    <h3>DDL</h3>
    <pre class="mono">{{ ddl }}</pre>
  </section>
</template>
<style scoped>.type { color: var(--text-muted); font-size: 11px; } .comment { font-style: italic; } .meta { color: var(--text-muted); }</style>
```

`InspectorColumn.vue`:
```vue
<script setup lang="ts">
import type { Column, SchemaDocument, Table } from '@verdant/core';
const props = defineProps<{ doc: SchemaDocument; table: Table; column: Column; note: string }>();
defineEmits<{ focus: [id: string]; select: [id: string]; note: [text: string] }>();
const cons = computed(() => props.doc.catalog.constraints.filter((k) => k.table === props.table.id && k.columns.includes(props.column.name)));
const idx = computed(() => props.doc.catalog.indexes.filter((i) => i.table === props.table.id && i.columns.includes(props.column.name)));
const rel = computed(() => props.doc.analysis.relationships.find((r) => r.from === props.table.id && r.fromColumns.includes(props.column.name)));
const referencedBy = computed(() => props.doc.analysis.relationships.filter((r) => r.to === props.table.id && r.toColumns.includes(props.column.name)));
const type = computed(() => props.doc.catalog.types.find((t) => t.id === props.column.type.replace(/\[\]$/, '')));
</script>
<template>
  <section>
    <h2 class="mono"><span class="link" @click="$emit('select', table.id)">{{ table.name }}</span>.{{ column.name }}</h2>
    <p class="mono">{{ column.type }} · {{ column.nullable ? 'nullable' : 'not null' }}<span v-if="column.identity"> · identity {{ column.identity }}</span></p>
    <p v-if="type" class="link" @click="$emit('select', type.id)">{{ type.kind }} {{ type.id }}<span v-if="type.labels"> ({{ type.labels.join(', ') }})</span></p>
    <p v-if="column.default !== null">default <code>{{ column.default }}</code></p>
    <p v-if="column.generated">generated <code>{{ column.generated }}</code></p>
    <p v-if="column.sequence">sequence <code>{{ column.sequence }}</code></p>
    <p v-if="column.comment" class="comment">{{ column.comment }}</p>
    <template v-if="rel"><h3>Foreign key</h3><p><span class="mono">{{ rel.id.split('.').pop() }}</span> → <span class="link mono" @click="$emit('focus', rel.to)">{{ rel.to }}</span> ({{ rel.toColumns.join(', ') }}) · {{ rel.fromCardinality }}-to-one{{ rel.fromOptional ? ', optional' : '' }}<span v-if="rel.audit" class="badge">audit</span></p></template>
    <template v-if="referencedBy.length"><h3>Referenced by</h3><ul><li v-for="r in referencedBy" :key="r.id" class="link mono" @click="$emit('focus', r.from)">{{ r.from }} ({{ r.fromColumns.join(', ') }})</li></ul></template>
    <template v-if="cons.length"><h3>Constraints</h3><ul><li v-for="k in cons" :key="k.id" class="mono">{{ k.kind }} {{ k.name }}</li></ul></template>
    <template v-if="idx.length"><h3>Indexes</h3><ul><li v-for="i in idx" :key="i.id" class="mono">{{ i.name }}{{ i.unique ? ' unique' : '' }}</li></ul></template>
    <h3>Your note</h3>
    <textarea :value="note" placeholder="Private note, stored in this browser only" @input="$emit('note', ($event.target as HTMLTextAreaElement).value)" />
  </section>
</template>
```

`InspectorRelationship.vue`:
```vue
<script setup lang="ts">
import type { Relationship, SchemaDocument } from '@verdant/core';
const props = defineProps<{ doc: SchemaDocument; rel: Relationship }>();
defineEmits<{ focus: [id: string]; select: [id: string] }>();
const k = computed(() => props.doc.catalog.constraints.find((x) => x.id === props.rel.id));
</script>
<template>
  <section>
    <h2 class="mono">{{ rel.id.split('.').pop() }}<span v-if="rel.audit" class="badge">audit</span></h2>
    <p><span class="link mono" @click="$emit('focus', rel.from)">{{ rel.from }}</span> ({{ rel.fromColumns.join(', ') }}) → <span class="link mono" @click="$emit('focus', rel.to)">{{ rel.to }}</span> ({{ rel.toColumns.join(', ') }})</p>
    <p>{{ rel.fromCardinality === 'many' ? 'many-to-one' : 'one-to-one' }}, {{ rel.fromOptional ? 'optional' : 'mandatory' }} on the referencing side</p>
    <ul v-if="k?.references"><li>on delete: {{ k.references.onDelete }}</li><li>on update: {{ k.references.onUpdate }}</li><li>match: {{ k.references.match }}</li><li v-if="k.references.deferrable">deferrable{{ k.references.initiallyDeferred ? ', initially deferred' : '' }}</li></ul>
  </section>
</template>
```

`InspectorCluster.vue`:
```vue
<script setup lang="ts">
import type { Cluster, SchemaDocument } from '@verdant/core';
const props = defineProps<{ doc: SchemaDocument; cluster: Cluster }>();
defineEmits<{ focus: [id: string]; select: [id: string] }>();
const rows = computed(() => [...props.cluster.tables].sort((a, b) => (props.doc.analysis.importance[b] ?? 0) - (props.doc.analysis.importance[a] ?? 0)));
const edges = computed(() => props.doc.analysis.clusterEdges.filter((e) => e.from === props.cluster.id || e.to === props.cluster.id));
</script>
<template>
  <section>
    <h2>{{ cluster.name }} <span class="badge">{{ cluster.schema }}</span></h2>
    <p class="muted">{{ cluster.tables.length }} tables · {{ edges.reduce((n, e) => n + e.count, 0) }} relationships to other clusters</p>
    <h3>Tables</h3><ul><li v-for="t in rows" :key="t" class="link mono" @click="$emit('focus', t)">{{ t }}</li></ul>
    <h3>Connected clusters</h3><ul><li v-for="e in edges" :key="e.from + e.to" class="link" @click="$emit('select', e.from === cluster.id ? e.to : e.from)">{{ e.from === cluster.id ? e.to : e.from }} · {{ e.count }}</li></ul>
  </section>
</template>
```

Wire `Inspector` into the right `Panel` in `index.vue`; `note`, `toggleHidden`, `togglePinned` write to the personal state introduced in Task 6 (until then, keep refs in `index.vue`).

- [ ] **Step 4: Run, expect PASS. Commit**

```bash
git add apps/explorer && git commit -m "feat(explorer): inspector for tables, columns, relationships, clusters and types with DDL excerpt"
```

---

### Task 4: Find path

**Files:**
- Create: `apps/explorer/app/components/PathPanel.vue`, `apps/explorer/app/composables/usePathQuery.ts`
- Modify: `apps/explorer/app/components/FocusView.vue` (path highlighting), `apps/explorer/app/pages/index.vue`
- Test: `apps/explorer/test/usePathQuery.test.ts`

**Interfaces:**
- `usePathQuery(doc, state)` → `{ paths: ComputedRef<Relationship[][]>; chosen: ComputedRef<Relationship[] | null>; pathTables: ComputedRef<Set<string>>; pathEdges: ComputedRef<Set<string>> }`. Uses `shortestPaths(doc, a, b, { includeAudit: state.audit, max: 5 })`.
- Flow: "Find path from here…" (inspector) or Shift-Enter in the palette sets a pending start in `index.vue`; the next table pick sets `update({ path: [a, b], pi: 0 })`. `PathPanel` lists the paths (table chain with column pairs), clicking one sets `pi`; "Show on canvas" focuses the first table with depth = min(3, pathLength) so the chain is visible; FocusView highlights `pathEdges`/`pathTables`.

- [ ] **Step 1: Test**

```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument } from '@verdant/core';
import { computePaths } from '../app/composables/usePathQuery';
const doc = parseDocument(JSON.parse(readFileSync(new URL('../../../packages/core/fixtures/tiny.json', import.meta.url), 'utf8')));
describe('computePaths', () => {
  it('returns chosen path tables and edges', () => {
    const r = computePaths(doc, ['app.users', 'app.projects'], 1, false);
    expect(r.paths.length).toBe(2); expect(r.chosen?.length).toBe(2);
    expect(r.pathTables.has('app.users')).toBe(true); expect(r.pathTables.has('app.projects')).toBe(true);
    expect(r.pathEdges.size).toBe(2);
  });
  it('clamps pi', () => { expect(computePaths(doc, ['app.users', 'app.projects'], 99, false).chosen).toEqual(computePaths(doc, ['app.users', 'app.projects'], 1, false).chosen); });
  it('null when no path', () => { expect(computePaths(doc, null, 0, true).chosen).toBeNull(); });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`usePathQuery.ts`:
```ts
import { shortestPaths, type Relationship, type SchemaDocument } from '@verdant/core';
import type { ViewState } from '~/utils/viewState';
export function computePaths(doc: SchemaDocument, path: [string, string] | null, pi: number, includeAudit: boolean) {
  const paths = path ? shortestPaths(doc, path[0], path[1], { includeAudit, max: 5 }) : [];
  const chosen = paths.length ? paths[Math.min(pi, paths.length - 1)]! : null;
  const pathTables = new Set<string>(); const pathEdges = new Set<string>();
  if (chosen && path) { pathTables.add(path[0]); for (const r of chosen) { pathTables.add(r.from); pathTables.add(r.to); pathEdges.add(r.id); } }
  return { paths, chosen, pathTables, pathEdges };
}
export function usePathQuery(doc: Ref<SchemaDocument | null>, state: ComputedRef<ViewState>) {
  const r = computed(() => doc.value ? computePaths(doc.value, state.value.path, state.value.pi, state.value.audit) : { paths: [] as Relationship[][], chosen: null, pathTables: new Set<string>(), pathEdges: new Set<string>() });
  return { paths: computed(() => r.value.paths), chosen: computed(() => r.value.chosen), pathTables: computed(() => r.value.pathTables), pathEdges: computed(() => r.value.pathEdges) };
}
```

`PathPanel.vue`:
```vue
<script setup lang="ts">
import type { Relationship } from '@verdant/core';
const props = defineProps<{ endpoints: [string, string]; paths: Relationship[][]; pi: number; pendingStart: string | null }>();
defineEmits<{ choose: [i: number]; show: []; clear: [] }>();
function chain(p: Relationship[]): string[] { const out = [props.endpoints[0]]; let cur = props.endpoints[0]; for (const r of p) { cur = r.from === cur ? r.to : r.from; out.push(cur); } return out; }
</script>
<template>
  <section class="path">
    <h3>Path {{ endpoints[0] }} → {{ endpoints[1] }}</h3>
    <p v-if="!paths.length" class="muted">No foreign-key path (audit edges are {{ 'excluded unless enabled' }}).</p>
    <ol><li v-for="(p, i) in paths" :key="i" :class="{ active: i === pi }" @click="$emit('choose', i)"><span class="mono">{{ chain(p).map((t) => t.split('.').pop()).join(' → ') }}</span> <span class="muted">{{ p.length }} hops</span></li></ol>
    <div class="actions"><button @click="$emit('show')">Show on canvas</button><button @click="$emit('clear')">Clear</button></div>
  </section>
</template>
<style scoped>ol { padding-left: 1.2rem; } li { cursor: pointer; padding: 3px 0; } li.active { color: var(--accent); font-weight: 600; } .muted { color: var(--text-muted); }</style>
```

FocusView: accept props `pathTables: Set<string>`, `pathEdges: Set<string>`; treat them as highlighted (same classes as hover highlight) when `state.path` is set and no hover is active. "Show on canvas": `update({ view: 'focus', t: path[0], d: Math.min(3, chosen.length) as 1|2|3 })`. If the path is longer than 3 hops, the panel says "showing the first 3 hops; step through the chain by focusing each table" and lists the chain as links.

- [ ] **Step 4: Run, expect PASS; manual: users → projects in Pagila (customer → film) shows two routes. Commit**

```bash
git add apps/explorer && git commit -m "feat(explorer): find path between two tables with canvas highlighting"
```

---

### Task 5: Keyboard navigation and minimap

**Files:**
- Create: `apps/explorer/app/composables/useKeyboard.ts`, `apps/explorer/app/components/Minimap.vue`, `apps/explorer/app/utils/spatialNav.ts`
- Test: `apps/explorer/test/spatialNav.test.ts`, `apps/explorer/test/useKeyboard.test.ts`

**Interfaces:**
- `spatialNav.ts`: `nextInDirection(nodes: Array<{ id; x; y; width; height }>, currentId: string, dir: 'left'|'right'|'up'|'down'): string | null` picks the nearest node whose centre lies in a 90° cone in that direction (Euclidean distance weighted 1:2 against the perpendicular offset).
- `useKeyboard(handlers)` installs a `keydown` listener on `window`; ignores events when the target is an input, textarea, contenteditable, or when the palette is open (except Cmd/Ctrl-K and Esc); maps keys per spec §9.2 to handler calls: `arrow(dir)`, `enter()`, `escape()`, `depth(+1|-1)`, `fit()`, `map()`, `toggleHidden()`, `toggleAudit()`, `toggleJunction()`, `palette()`.
- `Minimap.vue` props: `bounds`, `nodes: Array<{x,y,width,height}>`, `viewport: Rect`; emits `jump(worldX, worldY)` on click. 160×100 px in the canvas corner.

- [ ] **Step 1: Tests**

`spatialNav.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { nextInDirection } from '../app/utils/spatialNav';
const n = (id: string, x: number, y: number) => ({ id, x, y, width: 100, height: 50 });
const nodes = [n('c', 300, 300), n('r', 600, 310), n('l', 0, 290), n('u', 310, 0), n('d', 290, 600), n('far', 1200, 1200)];
describe('nextInDirection', () => {
  it('picks the nearest in each direction', () => {
    expect(nextInDirection(nodes, 'c', 'right')).toBe('r'); expect(nextInDirection(nodes, 'c', 'left')).toBe('l');
    expect(nextInDirection(nodes, 'c', 'up')).toBe('u'); expect(nextInDirection(nodes, 'c', 'down')).toBe('d');
  });
  it('null when nothing lies that way', () => { expect(nextInDirection(nodes, 'r', 'right')).toBeNull(); });
});
```

`useKeyboard.test.ts`:
```ts
import { describe, it, expect, vi } from 'vitest';
import { installKeyboard } from '../app/composables/useKeyboard';
describe('installKeyboard', () => {
  it('routes keys and ignores typing targets (Review Focus 4)', () => {
    const h = { arrow: vi.fn(), enter: vi.fn(), escape: vi.fn(), depth: vi.fn(), fit: vi.fn(), map: vi.fn(), toggleHidden: vi.fn(), toggleAudit: vi.fn(), toggleJunction: vi.fn(), palette: vi.fn(), paletteOpen: () => false };
    const off = installKeyboard(h);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })); expect(h.arrow).toHaveBeenCalledWith('left');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '+' })); expect(h.depth).toHaveBeenCalledWith(1);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true })); expect(h.palette).toHaveBeenCalled();
    const ta = document.createElement('textarea'); document.body.appendChild(ta); ta.focus();
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(h.arrow).toHaveBeenCalledTimes(1);
    off();
  });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`spatialNav.ts`:
```ts
export function nextInDirection(nodes: Array<{ id: string; x: number; y: number; width: number; height: number }>, currentId: string, dir: 'left' | 'right' | 'up' | 'down'): string | null {
  const cur = nodes.find((n) => n.id === currentId); if (!cur) return null;
  const cx = cur.x + cur.width / 2, cy = cur.y + cur.height / 2;
  let best: { id: string; d: number } | null = null;
  for (const n of nodes) {
    if (n.id === currentId) continue;
    const dx = n.x + n.width / 2 - cx, dy = n.y + n.height / 2 - cy;
    const along = dir === 'right' ? dx : dir === 'left' ? -dx : dir === 'down' ? dy : -dy;
    const perp = dir === 'left' || dir === 'right' ? Math.abs(dy) : Math.abs(dx);
    if (along <= 0 || perp > along) continue;
    const d = along + 2 * perp;
    if (!best || d < best.d) best = { id: n.id, d };
  }
  return best?.id ?? null;
}
```

`useKeyboard.ts`:
```ts
export interface KeyHandlers { arrow(dir: 'left' | 'right' | 'up' | 'down'): void; enter(): void; escape(): void; depth(delta: 1 | -1): void; fit(): void; map(): void; toggleHidden(): void; toggleAudit(): void; toggleJunction(): void; palette(): void; paletteOpen(): boolean }
const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
export function installKeyboard(h: KeyHandlers): () => void {
  const on = (e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); h.palette(); return; }
    if (typing(e.target) || h.paletteOpen()) { if (e.key === 'Escape' && !typing(e.target)) h.escape(); return; }
    const map: Record<string, () => void> = { ArrowLeft: () => h.arrow('left'), ArrowRight: () => h.arrow('right'), ArrowUp: () => h.arrow('up'), ArrowDown: () => h.arrow('down'), Enter: h.enter, Escape: h.escape, '+': () => h.depth(1), '=': () => h.depth(1), '-': () => h.depth(-1), f: h.fit, m: h.map, h: h.toggleHidden, a: h.toggleAudit, j: h.toggleJunction };
    const fn = map[e.key]; if (fn) { e.preventDefault(); fn(); }
  };
  window.addEventListener('keydown', on);
  return () => window.removeEventListener('keydown', on);
}
export function useKeyboard(h: KeyHandlers) { let off = () => {}; onMounted(() => { off = installKeyboard(h); }); onBeforeUnmount(() => off()); }
```

Handlers in `index.vue`: `arrow` → in focus view, `nextInDirection(scene.nodes, state.sel ?? state.t, dir)` → `update({ sel })`; in map view, move among tiles of the framed cluster or across cluster headers. `enter` → `focus(state.sel)` when sel is a table. `escape` → `router.back()` if history length > 1 else `toMap()`. `depth` → clamp 1..3. `fit` → active canvas `fit(scene.bounds)`. `map` → `toMap()`. `toggleHidden` → toggle "show hidden tables" flag in personal state (hidden tables temporarily visible, dimmed). `toggleAudit`/`toggleJunction` → `update({ audit: !state.audit })` etc. `palette` → open.

`Minimap.vue`:
```vue
<script setup lang="ts">
import type { Rect } from '~/utils/viewport';
const props = defineProps<{ bounds: Rect; nodes: Rect[]; viewport: Rect }>();
const emit = defineEmits<{ jump: [x: number, y: number] }>();
const W = 160, H = 100;
const k = computed(() => Math.min(W / Math.max(1, props.bounds.width), H / Math.max(1, props.bounds.height)));
const tx = (x: number) => (x - props.bounds.x) * k.value, ty = (y: number) => (y - props.bounds.y) * k.value;
function click(e: MouseEvent) { const r = (e.currentTarget as SVGElement).getBoundingClientRect(); emit('jump', props.bounds.x + (e.clientX - r.left) / k.value, props.bounds.y + (e.clientY - r.top) / k.value); }
</script>
<template>
  <svg class="minimap" :width="W" :height="H" @click="click">
    <rect v-for="(n, i) in nodes" :key="i" class="node" :x="tx(n.x)" :y="ty(n.y)" :width="Math.max(1, n.width * k)" :height="Math.max(1, n.height * k)" />
    <rect class="view" :x="tx(viewport.x)" :y="ty(viewport.y)" :width="viewport.width * k" :height="viewport.height * k" />
  </svg>
</template>
<style scoped>.minimap { position: absolute; right: 12px; bottom: 12px; background: var(--surface); border: 1px solid var(--border); border-radius: 6px; cursor: pointer; } .node { fill: var(--edge-faded); } .view { fill: var(--accent); fill-opacity: 0.15; stroke: var(--accent); }</style>
```

`Canvas.vue` exposes `visibleRect` and a `centerOn(x, y)`; `FocusView`/`MapView` place `<Minimap>` as a sibling of the SVG (absolute within `.canvas`) and handle `jump` with `centerOn`.

- [ ] **Step 4: Run, expect PASS; manual check of every key in spec §9.2. Commit**

```bash
git add apps/explorer && git commit -m "feat(explorer): keyboard navigation and minimap"
```

---

### Task 6: Personal state, theme, notices and resume

**Files:**
- Create: `apps/explorer/app/utils/storage.ts`, `apps/explorer/app/composables/usePersonalState.ts`, `apps/explorer/app/composables/useTheme.ts`, `apps/explorer/app/components/Notices.vue`
- Modify: `apps/explorer/app/pages/index.vue` (replace placeholder refs), `apps/explorer/app/components/FocusView.vue` (pinned tables are always included: pass `pinned` into `neighborhood` by merging into `nb.tables` before layout when within depth — simplest: after computing `nb`, add pinned tables that have any relationship to a table in `nb.tables`)
- Test: `apps/explorer/test/storage.test.ts`, `apps/explorer/test/usePersonalState.test.ts`

**Interfaces:**
- `storage.ts`: `safeStorage(): { get(key): string | null; set(key, value): boolean; remove(key): void; available: boolean }` wrapping `localStorage` in try/catch (returns `available: false` on any throw, including `SecurityError` on access and `QuotaExceededError` on set).
- `PersonalState { hidden: string[]; pinned: string[]; notes: Record<string, string>; clusterNames: Record<string, string>; unfolded: string[]; lastUrl: string | null }`; `usePersonalState(fingerprint: Ref<string | null>)` → `{ hidden: Ref<Set<string>>; pinned; unfolded; notes: Ref<Record<string,string>>; clusterNames; lastUrl; available: boolean; toggleHidden(id); togglePinned(id); toggleFold(id); setNote(id, text); renameCluster(id, name); previousKeys(): string[]; importFrom(key) }` persisted under `verdant:<fingerprint>` on every change (debounced 200 ms).
- `useTheme()` → `{ theme: Ref<'system'|'light'|'dark'>; cycle() }` sets `data-theme` on `<html>`; stored under `verdant:theme`.
- `Notices.vue`: stacked dismissible messages from URL parse notices, storage unavailability, worker fallback, and the "Resume where you left off?" offer when `lastUrl` differs from the current URL on first load.

- [ ] **Step 1: Tests**

`storage.test.ts`:
```ts
import { describe, it, expect, vi } from 'vitest';
import { safeStorage } from '../app/utils/storage';
describe('safeStorage', () => {
  it('reads and writes', () => { const s = safeStorage(); expect(s.set('k', 'v')).toBe(true); expect(s.get('k')).toBe('v'); s.remove('k'); expect(s.get('k')).toBeNull(); });
  it('reports unavailable when access throws (Review Focus 2)', () => {
    const spy = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new DOMException('denied', 'SecurityError'); });
    const s = safeStorage(); expect(s.available).toBe(false); expect(s.get('k')).toBeNull(); expect(s.set('k', 'v')).toBe(false); spy.mockRestore();
  });
  it('set returns false on quota errors', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    expect(safeStorage().set('k', 'v')).toBe(false); spy.mockRestore();
  });
});
```

`usePersonalState.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { ref, nextTick } from 'vue';
import { usePersonalState } from '../app/composables/usePersonalState';
describe('usePersonalState', () => {
  it('persists per fingerprint and reloads', async () => {
    localStorage.clear();
    const fp = ref<string | null>('abc');
    const a = usePersonalState(fp); a.toggleHidden('t1'); a.setNote('t1', 'hello'); a.toggleFold('t2');
    await new Promise((r) => setTimeout(r, 250));
    expect(JSON.parse(localStorage.getItem('verdant:abc')!)).toMatchObject({ hidden: ['t1'], notes: { t1: 'hello' }, unfolded: ['t2'] });
    const b = usePersonalState(ref('abc')); await nextTick();
    expect(b.hidden.value.has('t1')).toBe(true); expect(b.notes.value['t1']).toBe('hello');
  });
  it('switching fingerprint starts clean and lists previous keys', async () => {
    localStorage.clear(); localStorage.setItem('verdant:old', JSON.stringify({ hidden: ['x'], pinned: [], notes: {}, clusterNames: {}, unfolded: [], lastUrl: null }));
    const s = usePersonalState(ref('new')); await nextTick();
    expect(s.hidden.value.size).toBe(0); expect(s.previousKeys()).toEqual(['old']);
    s.importFrom('old'); expect(s.hidden.value.has('x')).toBe(true);
  });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`storage.ts`:
```ts
export function safeStorage() {
  let ls: Storage | null = null;
  try { ls = window.localStorage; ls.getItem('verdant:probe'); } catch { ls = null; }
  return {
    available: ls !== null,
    get(key: string): string | null { try { return ls?.getItem(key) ?? null; } catch { return null; } },
    set(key: string, value: string): boolean { try { ls?.setItem(key, value); return ls !== null; } catch { return false; } },
    remove(key: string): void { try { ls?.removeItem(key); } catch { /* ignore */ } },
    keys(): string[] { try { return ls ? Array.from({ length: ls.length }, (_, i) => ls!.key(i)!).filter(Boolean) : []; } catch { return []; } },
  };
}
```

`usePersonalState.ts`:
```ts
import { safeStorage } from '~/utils/storage';
export interface PersonalState { hidden: string[]; pinned: string[]; notes: Record<string, string>; clusterNames: Record<string, string>; unfolded: string[]; lastUrl: string | null }
const EMPTY = (): PersonalState => ({ hidden: [], pinned: [], notes: {}, clusterNames: {}, unfolded: [], lastUrl: null });

export function usePersonalState(fingerprint: Ref<string | null>) {
  const storage = safeStorage();
  const hidden = ref(new Set<string>()), pinned = ref(new Set<string>()), unfolded = ref(new Set<string>());
  const notes = ref<Record<string, string>>({}), clusterNames = ref<Record<string, string>>({}), lastUrl = ref<string | null>(null);
  const key = () => (fingerprint.value ? `verdant:${fingerprint.value}` : null);
  function load() {
    const k = key(); const raw = k ? storage.get(k) : null; let s = EMPTY();
    if (raw) { try { s = { ...EMPTY(), ...JSON.parse(raw) }; } catch { s = EMPTY(); } }
    hidden.value = new Set(s.hidden); pinned.value = new Set(s.pinned); unfolded.value = new Set(s.unfolded); notes.value = s.notes; clusterNames.value = s.clusterNames; lastUrl.value = s.lastUrl;
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  function save() { const k = key(); if (!k) return; if (timer) clearTimeout(timer); timer = setTimeout(() => { storage.set(k, JSON.stringify({ hidden: [...hidden.value], pinned: [...pinned.value], notes: notes.value, clusterNames: clusterNames.value, unfolded: [...unfolded.value], lastUrl: lastUrl.value } satisfies PersonalState)); }, 200); }
  watch(fingerprint, load, { immediate: true });
  const toggle = (set: Ref<Set<string>>, id: string) => { const n = new Set(set.value); n.has(id) ? n.delete(id) : n.add(id); set.value = n; save(); };
  return {
    hidden, pinned, unfolded, notes, clusterNames, lastUrl, available: storage.available,
    toggleHidden: (id: string) => toggle(hidden, id), togglePinned: (id: string) => toggle(pinned, id), toggleFold: (id: string) => toggle(unfolded, id),
    setNote(id: string, text: string) { const n = { ...notes.value }; if (text.trim()) n[id] = text; else delete n[id]; notes.value = n; save(); },
    renameCluster(id: string, name: string) { clusterNames.value = { ...clusterNames.value, [id]: name }; save(); },
    setLastUrl(url: string) { lastUrl.value = url; save(); },
    previousKeys: () => storage.keys().filter((k) => k.startsWith('verdant:') && k !== key() && k !== 'verdant:theme' && k !== 'verdant:probe').map((k) => k.slice('verdant:'.length)),
    importFrom(fp: string) { const raw = storage.get(`verdant:${fp}`); if (!raw) return; try { const s = { ...EMPTY(), ...JSON.parse(raw) } as PersonalState; hidden.value = new Set(s.hidden); pinned.value = new Set(s.pinned); unfolded.value = new Set(s.unfolded); notes.value = s.notes; clusterNames.value = s.clusterNames; save(); } catch { /* ignore */ } },
  };
}
```

`useTheme.ts`:
```ts
import { safeStorage } from '~/utils/storage';
export function useTheme() {
  const storage = safeStorage();
  const theme = ref<'system' | 'light' | 'dark'>((storage.get('verdant:theme') as 'light' | 'dark' | null) ?? 'system');
  const apply = () => { if (!import.meta.client) return; const el = document.documentElement; if (theme.value === 'system') el.removeAttribute('data-theme'); else el.setAttribute('data-theme', theme.value); };
  watch(theme, () => { apply(); if (theme.value === 'system') storage.remove('verdant:theme'); else storage.set('verdant:theme', theme.value); }, { immediate: true });
  return { theme, cycle() { theme.value = theme.value === 'system' ? 'dark' : theme.value === 'dark' ? 'light' : 'system'; } };
}
```

`Notices.vue`: props `items: Array<{ id: string; text: string; action?: { label: string; run: () => void } }>`; emits `dismiss(id)`; renders a stack at the top-centre of the canvas area. `index.vue` builds the list: URL notices, `!personal.available` → "Personal notes and hidden tables can't be saved in this browser.", `fallback` → "Layout engine unavailable; showing a simple grid.", resume offer when `lastUrl && lastUrl !== location.search` on first load with action `router.replace(lastUrl)`; `setLastUrl` is called on every route change. The map's cluster header uses `clusterNames[c.id] ?? c.name`, and the rail offers rename via double-click on a cluster name (inline input → `renameCluster`).

FocusView: before building the graph, extend `nb.tables` with pinned tables that have at least one relationship to a table already in `nb.tables`, and add those relationships; both are filtered through hidden/audit flags the same way.

- [ ] **Step 4: Run, expect PASS; manual: hide a table, reload, it stays hidden; change schema.json to pagila, state is clean and the import offer appears. Commit**

```bash
git add apps/explorer && git commit -m "feat(explorer): localStorage personal state, theme toggle, notices and resume"
```

---

### Task 7: Extraction report view

**Files:**
- Create: `apps/explorer/app/components/ReportPanel.vue`
- Modify: `apps/explorer/app/pages/index.vue`

- [ ] **Step 1: Implement**

`ReportPanel.vue`: a modal listing `doc.catalog.extraction.warnings` grouped by `code` with counts, each row showing `message` and a link to the object when it resolves to a table (`select`); summary line of database name, server version, source, extracted-at, table/column/constraint/index/type counts; "Copy JSON" button that copies the warnings array via `navigator.clipboard`. Opened from the top bar's warning button; closed by Esc or the backdrop.

- [ ] **Step 2: Test**

```ts
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { parseDocument } from '@verdant/core';
import ReportPanel from '../app/components/ReportPanel.vue';
const doc = parseDocument(JSON.parse(readFileSync(new URL('../../../packages/core/fixtures/tiny.json', import.meta.url), 'utf8')));
describe('ReportPanel', () => {
  it('groups warnings by code and shows counts', () => {
    const w = mount(ReportPanel, { props: { doc, open: true } });
    expect(w.text()).toContain('dump_no_stats'); expect(w.text()).toContain('7 tables');
  });
});
```

- [ ] **Step 3: Run, expect PASS. Commit**

```bash
git add apps/explorer && git commit -m "feat(explorer): extraction report panel"
```

---

### Task 8: `verdant build` and `verdant serve`

**Files:**
- Create: `packages/cli/src/commands/build.ts`, `packages/cli/src/commands/serve.ts`
- Modify: `packages/cli/src/main.ts`, `README.md`
- Test: `packages/cli/test/build.test.ts`

**Interfaces:**
- `verdant build --schema schema.json -o dist/ [--base ./]`: validates the document, copies it to `apps/explorer/public/schema.json`, runs `nuxt generate` with `NUXT_PUBLIC_MODE=static`, empties `-o` and copies `.output/public/*` into it. Exit 2 on validation failure, 1 on build failure.
- `verdant serve --url <conn> [--port 3000]`: runs `nuxt dev` (development) or, when `--prod`, `nuxt build` once then `node .output/server/index.mjs`, with `NUXT_PUBLIC_MODE=live`, `NUXT_DATABASE_URL=<conn>`, `PORT`.
- Explorer location: resolved from the installed `@verdant/explorer` package via `import.meta.resolve('@verdant/explorer/package.json')`; add `"exports": { "./package.json": "./package.json" }` to the explorer package.

- [ ] **Step 1: Test**

```ts
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const bin = fileURLToPath(new URL('../bin/verdant.mjs', import.meta.url));
const tinyDoc = fileURLToPath(new URL('../../core/fixtures/tiny.json', import.meta.url));

describe('verdant build', { timeout: 300_000 }, () => {
  it('generates a static site and replaces stale output (Review Focus 5)', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'verdant-build-')), 'dist');
    const r = spawnSync('node', [bin, 'build', '--schema', tinyDoc, '-o', out], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(out, 'index.html'))).toBe(true); expect(existsSync(join(out, 'schema.json'))).toBe(true);
    writeFileSync(join(out, 'stale.txt'), 'x');
    const r2 = spawnSync('node', [bin, 'build', '--schema', tinyDoc, '-o', out], { encoding: 'utf8' });
    expect(r2.status).toBe(0); expect(existsSync(join(out, 'stale.txt'))).toBe(false);
    expect(readdirSync(join(out, 'assets')).length).toBeGreaterThan(0);
  });
  it('rejects an invalid document', () => {
    const bad = join(mkdtempSync(join(tmpdir(), 'verdant-build-')), 'bad.json'); writeFileSync(bad, '{"version":9}');
    expect(spawnSync('node', [bin, 'build', '--schema', bad, '-o', join(tmpdir(), 'x')], { encoding: 'utf8' }).status).toBe(2);
  });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`build.ts`:
```ts
import { defineCommand } from 'citty';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDocument, CliError } from '../io.ts';

export function explorerDir(): string { return dirname(fileURLToPath(import.meta.resolve('@verdant/explorer/package.json'))); }

export default defineCommand({
  meta: { name: 'build', description: 'Generate a static explorer site from a schema document' },
  args: { schema: { type: 'string', required: true }, output: { type: 'string', alias: 'o', default: 'dist' }, base: { type: 'string', default: './' } },
  run({ args }) {
    const doc = readDocument(args.schema); // throws ZodError → exit 2 via main
    const dir = explorerDir(); const out = resolve(args.output);
    mkdirSync(join(dir, 'public'), { recursive: true });
    writeFileSync(join(dir, 'public', 'schema.json'), JSON.stringify(doc));
    const r = spawnSync('npx', ['nuxt', 'generate'], { cwd: dir, stdio: 'inherit', env: { ...process.env, NUXT_PUBLIC_MODE: 'static', NUXT_APP_BASE_URL: args.base } });
    if (r.status !== 0) throw new CliError('nuxt generate failed', 1);
    rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
    cpSync(join(dir, '.output', 'public'), out, { recursive: true });
    console.error(`wrote ${out}`);
  },
});
```

`serve.ts`:
```ts
import { defineCommand } from 'citty';
import { spawnSync } from 'node:child_process';
import { explorerDir } from './build.ts';
import { CliError } from '../io.ts';
export default defineCommand({
  meta: { name: 'serve', description: 'Run the explorer against a live database' },
  args: { url: { type: 'string' }, port: { type: 'string', default: '3000' }, prod: { type: 'boolean', default: false } },
  run({ args }) {
    const url = args.url ?? process.env['DATABASE_URL']; if (!url) throw new CliError('provide --url or DATABASE_URL');
    const env = { ...process.env, NUXT_PUBLIC_MODE: 'live', NUXT_DATABASE_URL: url, PORT: args.port };
    const dir = explorerDir();
    if (!args.prod) { spawnSync('npx', ['nuxt', 'dev', '--port', args.port], { cwd: dir, stdio: 'inherit', env }); return; }
    if (spawnSync('npx', ['nuxt', 'build'], { cwd: dir, stdio: 'inherit', env }).status !== 0) throw new CliError('nuxt build failed', 1);
    spawnSync('node', ['.output/server/index.mjs'], { cwd: dir, stdio: 'inherit', env });
  },
});
```

In `main.ts`, treat `ZodError` as exit 2 with the first five issues printed. Register `build` and `serve`. Update README with the full CLI synopsis and a "Static site" section (open `dist/index.html` directly or host the folder).

- [ ] **Step 4: Run, expect PASS (this test runs a full Nuxt build, 1–3 minutes). Commit**

```bash
git add packages/cli apps/explorer README.md && git commit -m "feat(cli): verdant build (static site) and serve (live mode)"
```

---

### Task 9: Playwright end-to-end and performance budgets

**Files:**
- Create: `apps/explorer/playwright.config.ts`, `apps/explorer/e2e/journeys.spec.ts`, `apps/explorer/e2e/perf.spec.ts`, `apps/explorer/e2e/helpers.ts`, `apps/explorer/scripts/build-fixture-sites.mjs`
- Modify: `apps/explorer/package.json` (scripts `e2e`, `e2e:build`), `.github/workflows/ci.yml`

**Interfaces:**
- `scripts/build-fixture-sites.mjs` runs `verdant build` for `pagila.json` → `e2e-sites/pagila` and `synthetic-500.json` → `e2e-sites/synthetic` (gitignored).
- Playwright `webServer`: `npx sirv e2e-sites --port 4173 --single` is not used because two sites need distinct roots; instead serve `e2e-sites` as a folder and open `/pagila/` and `/synthetic/`. `baseURL: 'http://127.0.0.1:4173'`.

- [ ] **Step 1: Config and helpers**

`playwright.config.ts`:
```ts
import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: 'e2e', timeout: 60_000, retries: 0, use: { baseURL: 'http://127.0.0.1:4173', viewport: { width: 1440, height: 900 } },
  webServer: { command: 'npx sirv e2e-sites --port 4173 --quiet', port: 4173, reuseExistingServer: true },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
```

`e2e/helpers.ts`:
```ts
import type { Page } from '@playwright/test';
export async function open(page: Page, site: 'pagila' | 'synthetic', query = '') { await page.goto(`/${site}/${query}`); await page.waitForSelector('.map, .focus-scene', { timeout: 30_000 }); }
export const table = (page: Page, id: string) => page.locator(`[data-table="${id}"]`).first();
```

- [ ] **Step 2: Journeys**

`e2e/journeys.spec.ts`:
```ts
import { test, expect } from '@playwright/test';
import { open, table } from './helpers';

test('map first, then focus, depth, path, URL reload, back, dark mode', async ({ page }) => {
  await open(page, 'pagila');
  await expect(page.locator('.cluster')).toHaveCount(1); // public ≤ 25 tables → one cluster
  await expect(page.locator('.tile')).toHaveCount(await page.locator('.rail li').count());

  await page.keyboard.press('Meta+k'); await page.getByPlaceholder(/table, table\.column/).fill('film');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/view=focus&t=public\.film/);
  await expect(table(page, 'public.film')).toBeVisible();
  await expect(page.locator('[data-edge="public.inventory.inventory_film_id_fkey"] .mark')).toHaveCount(2);

  await page.keyboard.press('+'); await expect(page).toHaveURL(/d=2/);
  await expect(table(page, 'public.rental')).toBeVisible();

  await table(page, 'public.film').click(); await page.getByRole('button', { name: 'Find path from here…' }).click();
  await page.keyboard.press('Meta+k'); await page.getByPlaceholder(/table, table\.column/).fill('customer'); await page.keyboard.press('Shift+Enter');
  await expect(page).toHaveURL(/path=public\.film,public\.customer/);
  await expect(page.locator('.path ol li')).toHaveCount(1);

  const url = page.url(); await page.reload(); await page.waitForSelector('.focus-scene');
  expect(page.url()).toBe(url); await expect(page.locator('.path ol li')).toHaveCount(1);

  await page.goBack(); await page.goBack(); await page.goBack(); await page.goBack(); await expect(page.locator('.map')).toBeVisible();

  await page.getByTitle('Toggle theme').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('hidden tables persist across reload', async ({ page }) => {
  await open(page, 'pagila', '?view=focus&t=public.film');
  await table(page, 'public.language').click(); await page.getByRole('button', { name: 'Hide' }).click();
  await expect(table(page, 'public.language')).toHaveCount(0);
  await page.reload(); await page.waitForSelector('.focus-scene');
  await expect(table(page, 'public.language')).toHaveCount(0);
  await expect(page.locator('.status')).toContainText('1 hidden');
});

test('unknown table in URL falls back to the map with a notice', async ({ page }) => {
  await open(page, 'pagila', '?view=focus&t=public.nope');
  await expect(page.locator('.map')).toBeVisible(); await expect(page.locator('.notices')).toContainText('public.nope');
});

test('synthetic map renders clusters and hub focus shows a badge', async ({ page }) => {
  await open(page, 'synthetic');
  expect(await page.locator('.cluster').count()).toBeGreaterThan(10);
  await open(page, 'synthetic', '?view=focus&t=core.users');
  await expect(page.locator('[data-table="core.users"] [data-hub]')).toBeVisible();
});
```

- [ ] **Step 3: Performance budgets**

`e2e/perf.spec.ts`:
```ts
import { test, expect } from '@playwright/test';
import { open } from './helpers';

test('map first paint under 1 s on 500 tables', async ({ page }) => {
  const t0 = Date.now(); await page.goto('/synthetic/'); await page.waitForSelector('.map .cluster');
  expect(Date.now() - t0).toBeLessThan(1000 + 300 /* allowance for page load over the static server */);
});

test('depth-2 focus layout under 300 ms', async ({ page }) => {
  await open(page, 'synthetic', '?view=focus&t=billing.invoice&d=2');
  const ms = await page.evaluate(() => (window as unknown as { __verdantLastLayoutMs: number }).__verdantLastLayoutMs);
  expect(ms).toBeLessThan(300);
});

test('panning holds 60 fps', async ({ page }) => {
  await open(page, 'synthetic', '?view=focus&t=core.tenants&d=2');
  const canvas = page.locator('.canvas'); const box = (await canvas.boundingBox())!;
  const fps = await page.evaluate(async () => {
    const frames: number[] = []; let last = performance.now(); let stop = false;
    const tick = (t: number) => { frames.push(t - last); last = t; if (!stop) requestAnimationFrame(tick); }; requestAnimationFrame(tick);
    await new Promise((r) => setTimeout(r, 50)); (window as unknown as { __stopFps: () => void }).__stopFps = () => { stop = true; };
    return frames;
  }).then(() => 0);
  await page.mouse.move(box.x + 400, box.y + 400); await page.mouse.down();
  for (let i = 0; i < 40; i++) await page.mouse.move(box.x + 400 + i * 8, box.y + 400 + i * 4);
  await page.mouse.up();
  const longFrames = await page.evaluate(() => { (window as unknown as { __stopFps: () => void }).__stopFps(); return 0; });
  void fps; void longFrames;
  // Simpler, robust measurement: count long tasks during the drag via PerformanceObserver installed before the drag.
});
```

Replace the sketch above with the long-task approach: before the drag, `page.evaluate` installs `new PerformanceObserver(list => window.__long += list.getEntries().length).observe({ entryTypes: ['longtask'] })`; after the drag, assert `window.__long === 0` (no frame over 50 ms). `useFocusScene` must set `window.__verdantLastLayoutMs = result.ms` after each layout so the depth-2 test can read it.

- [ ] **Step 4: Scripts and CI**

`scripts/build-fixture-sites.mjs`:
```js
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const bin = fileURLToPath(new URL('../../../packages/cli/bin/verdant.mjs', import.meta.url));
for (const [name, doc] of [['pagila', 'pagila.json'], ['synthetic', 'synthetic-500.json']]) {
  const r = spawnSync('node', [bin, 'build', '--schema', fileURLToPath(new URL(`../../../packages/core/fixtures/${doc}`, import.meta.url)), '-o', fileURLToPath(new URL(`../e2e-sites/${name}`, import.meta.url)), '--base', `/${name}/`], { stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
```

`package.json` scripts: `"e2e:build": "node scripts/build-fixture-sites.mjs"`, `"e2e": "playwright test"`. Dev dependencies: `@playwright/test`, `sirv-cli`. Add `e2e-sites/` to `.gitignore`. CI: after unit tests, `pnpm --filter @verdant/explorer e2e:build && npx playwright install --with-deps chromium && pnpm --filter @verdant/explorer e2e`.

- [ ] **Step 5: Run and fix until green**

Run: `pnpm --filter @verdant/explorer e2e:build && pnpm --filter @verdant/explorer e2e`
Expected: all journeys pass; both budgets pass. If the depth-2 budget fails, first try ELK options `elk.layered.nodePlacement.strategy: 'SIMPLE'` and `elk.layered.crossingMinimization.thoroughness: '3'`; if it still fails, lower the neighbour cap for depth 2 to 30 and record the measured number in the README's "Performance" section. Report actual numbers in the task summary, not just pass/fail.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "test(explorer): Playwright journeys and performance budgets on generated sites"
```

---

### Task 10: Polish pass against the spec

**Files:** as needed; no new subsystems.

- [ ] **Step 1: Walk spec §9 and §10 line by line in the browser** with `pagila` and `synthetic-500`: every listed interaction, every notation case (find one example each of optional many, mandatory many, one-to-one, junction, view dependency, partition link), both themes, contrast of text on `--surface` and `--bg` (check with the browser's accessibility panel: ≥ 4.5:1 for body text, ≥ 3:1 for 11px muted text raised to 12px if it fails).
- [ ] **Step 2: Fix discrepancies** with a test for each fix where a unit or component test can express it.
- [ ] **Step 3: README** screenshots (light and dark) of the Pagila map and `film` focus, stored under `docs/images/`.
- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "chore(explorer): spec polish pass and README screenshots"
```

---

## Self-review notes

- Spec §9.1 page layout: Task 1. §9.2 palette/search syntax: Task 2; hover/select/inspector: Task 3 (plus Plan 2a Task 9); find path: Task 4; keyboard: Task 5; inspector notes: Task 3/6. §9.4 personal state: Task 6. §11 report and error paths: Task 7 (report), Plan 2a Tasks 1/4 (errors). §12 e2e and budgets: Task 9. §13 build/serve: Task 8. §10 themes and contrast: Tasks 6 and 10.
- Review Focus 1–5 pinned to Tasks 2, 6, 3, 5, 8.
- Names consistent with Plan 2a: `useViewState().update/focus/toMap`, `useFocusScene`, `layoutClient()`, `FocusScene.nodes`, `Canvas.fit`, `TableBox` emits, `clusterHue`.
- Gaps accepted: spec §9.2 "Tab cycles columns in the inspector" is native focus order over the column list items (each is focusable via `tabindex="0"`), added in Task 3 without a dedicated test.
