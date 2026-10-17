# verdant Explorer Foundation Implementation Plan (Plan 2a)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stand up `apps/explorer` (Nuxt) so it loads a schema document in static or live mode, holds view state in the URL, lays out map and focus views with ELK in a Web Worker, and renders them as pannable, zoomable, level-of-detail SVG with correct crow's-foot notation.

**Architecture:** Nuxt 4 app in SPA mode (`ssr: false`), so `nuxt generate` emits a static shell that fetches `schema.json` (static) or `/api/schema` (live). All layout runs in a module Web Worker that imports elkjs; the main thread builds layout requests from `@verdant/core` query results (deterministic geometry from column counts, no DOM measurement). Rendering is hand-written SVG in Vue components with viewport culling and zoom-based level of detail.

**Tech Stack:** Nuxt 4.6, Vue 3.5, TypeScript strict, elkjs 0.12, `@verdant/core` (Plan 1), Vitest 5 + `@vue/test-utils` + happy-dom for component tests, `@fontsource-variable/inter`, `@fontsource-variable/jetbrains-mono`.

**Spec:** `docs/superpowers/specs/2026-10-15-verdant-design.md`

**Prerequisite:** Plan 1 (`docs/superpowers/plans/2026-10-15-verdant-core-cli.md`) complete: `@verdant/core` exports `parseDocument`, `neighborhood`, `shortestPaths`, `extractLive`, `buildDocumentFromCatalog`, fixtures `tiny.json`, `pagila.json`, `synthetic-500.json`.

## Global Constraints

- TypeScript strict. Node 24. pnpm workspace. Nuxt 4.6 floor, Vue 3.5, elkjs 0.12. (spec §14)
- Static mode fetches `./schema.json` relative to the page; live mode fetches `/api/schema`. The same components render both. (spec §4)
- All view state lives in query parameters on `/`. (spec §4, §9.3)
- Layout runs in a Web Worker; the UI never blocks. Layout results are cached per view key. (spec §8)
- Crow's foot notation: referencing end crow's foot with circle (optional) or bar (mandatory); referenced end bar; one-to-one bar both ends; collapsed junction crow's feet both ends; view dependencies dashed with no end marks; partition/inheritance hollow triangle at parent. (spec §10)
- Level of detail: full boxes above 40% zoom; names only 15–40%; flat rectangles below 15%; edges single lines without end marks below 40%; off-screen elements not rendered. (spec §10)
- Inter and JetBrains Mono bundled locally. WCAG AA contrast in both themes. (spec §10)
- No machine-specific paths. No company schema committed.

## Review Focus

1. A schema document whose FK references a table absent from `catalog.tables` (schema filter) must render the focus view without throwing; the missing table is simply not drawn. Test in Task 6 (request builder skips unknown ids).
2. A table with zero columns (possible for `CREATE TABLE t ()`) must still get a box with the header only, and ELK ports must not be created for it. Test in Task 6.
3. Two relationships between the same two tables on the same columns in opposite directions (mutual FKs) must produce two distinct edges with distinct ids. Test in Task 6.
4. A URL with an unknown `t=` table id must land on the map with a dismissible notice, not a blank canvas. Test in Task 3 (state parser) and Task 8 (view fallback).
5. The worker failing to load (blocked by CSP or a broken bundle) must fall back to the grid layout with straight edges, as spec §11 requires. Test in Task 4 (`layoutClient` resolves with `fallback: true` when the worker errors).

---

### Task 1: Nuxt app scaffold and document loading

**Files:**
- Create: `apps/explorer/package.json`, `apps/explorer/nuxt.config.ts`, `apps/explorer/tsconfig.json`, `apps/explorer/vitest.config.ts`, `apps/explorer/app/app.vue`, `apps/explorer/app/pages/index.vue`, `apps/explorer/app/composables/useSchemaDocument.ts`, `apps/explorer/app/components/ErrorPanel.vue`, `apps/explorer/app/assets/css/main.css`, `apps/explorer/public/schema.json` (copy of `packages/core/fixtures/tiny.json` as the dev default)
- Test: `apps/explorer/test/useSchemaDocument.test.ts`

**Interfaces:**
- Produces: `useSchemaDocument(): { doc: Ref<SchemaDocument | null>; error: Ref<LoadError | null>; loading: Ref<boolean>; reload(): Promise<void> }` where `LoadError = { kind: 'network' | 'invalid' | 'server'; message: string; details?: string[]; hint?: string }`. `loadDocument(fetchImpl, mode: 'static' | 'live'): Promise<SchemaDocument>` is the pure function tested.
- Runtime config: `public.mode` (`'static'|'live'`, from `NUXT_PUBLIC_MODE`, default `static`).

- [ ] **Step 1: Package and config**

`apps/explorer/package.json`:
```json
{
  "name": "@verdant/explorer",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "nuxt dev",
    "generate": "nuxt generate",
    "preview": "nuxt preview",
    "test": "vitest run",
    "typecheck": "nuxt typecheck"
  },
  "dependencies": {
    "@verdant/core": "workspace:*",
    "nuxt": "^4.6.1",
    "vue": "^3.5.44",
    "elkjs": "^0.12.0",
    "@fontsource-variable/inter": "^5.0.0",
    "@fontsource-variable/jetbrains-mono": "^5.0.0"
  },
  "devDependencies": {
    "@vue/test-utils": "^2.4.6",
    "happy-dom": "^15.0.0",
    "@nuxt/test-utils": "^3.19.0",
    "vue-tsc": "^2.2.0"
  }
}
```

`apps/explorer/nuxt.config.ts`:
```ts
export default defineNuxtConfig({
  ssr: false,
  compatibilityDate: '2026-01-01',
  app: { baseURL: './', buildAssetsDir: 'assets/', head: { title: 'verdant', meta: [{ name: 'viewport', content: 'width=device-width, initial-scale=1' }] } },
  css: ['@fontsource-variable/inter', '@fontsource-variable/jetbrains-mono', '~/assets/css/main.css'],
  runtimeConfig: { databaseUrl: '', cacheTtlSeconds: 300, public: { mode: 'static' } },
  nitro: { prerender: { routes: ['/'] } },
  vite: { worker: { format: 'es' }, optimizeDeps: { include: ['elkjs/lib/elk.bundled.js'] } },
  typescript: { strict: true, typeCheck: false },
});
```

`baseURL: './'` makes the generated site relocatable (open from disk, host under any path). `verdant build` in Plan 2b copies the output.

`apps/explorer/tsconfig.json`:
```json
{ "extends": "./.nuxt/tsconfig.json" }
```

`apps/explorer/vitest.config.ts`:
```ts
import { defineVitestConfig } from '@nuxt/test-utils/config';
export default defineVitestConfig({ test: { environment: 'happy-dom', include: ['test/**/*.test.ts'] } });
```

- [ ] **Step 2: Write the failing test**

`apps/explorer/test/useSchemaDocument.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { loadDocument } from '../app/composables/useSchemaDocument';

const tiny = JSON.parse(readFileSync(new URL('../../../packages/core/fixtures/tiny.json', import.meta.url), 'utf8'));
const fetchWith = (status: number, body: unknown) => (async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('loadDocument', () => {
  it('static mode fetches ./schema.json and validates', async () => {
    let url = '';
    const f = (async (u: string) => { url = u; return new Response(JSON.stringify(tiny)); }) as unknown as typeof fetch;
    const doc = await loadDocument(f, 'static');
    expect(url).toBe('./schema.json'); expect(doc.catalog.tables).toHaveLength(7);
  });
  it('live mode fetches /api/schema', async () => {
    let url = '';
    const f = (async (u: string) => { url = u; return new Response(JSON.stringify(tiny)); }) as unknown as typeof fetch;
    await loadDocument(f, 'live'); expect(url).toBe('/api/schema');
  });
  it('reports validation errors with details', async () => {
    await expect(loadDocument(fetchWith(200, { version: 2 }), 'static')).rejects.toMatchObject({ kind: 'invalid' });
  });
  it('reports server errors with the sanitized message from the API', async () => {
    await expect(loadDocument(fetchWith(500, { message: 'password authentication failed', hint: 'check DATABASE_URL' }), 'live')).rejects.toMatchObject({ kind: 'server', message: 'password authentication failed', hint: 'check DATABASE_URL' });
  });
  it('reports network failures', async () => {
    const f = (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    await expect(loadDocument(f, 'static')).rejects.toMatchObject({ kind: 'network' });
  });
});
```

- [ ] **Step 3: Run, expect FAIL**

Run: `pnpm install && pnpm --filter @verdant/explorer test`

- [ ] **Step 4: Implement**

`apps/explorer/app/composables/useSchemaDocument.ts`:
```ts
import { parseDocument, type SchemaDocument } from '@verdant/core';
import { ZodError } from 'zod';

export interface LoadError { kind: 'network' | 'invalid' | 'server'; message: string; details?: string[]; hint?: string }

export async function loadDocument(fetchImpl: typeof fetch, mode: 'static' | 'live'): Promise<SchemaDocument> {
  const url = mode === 'live' ? '/api/schema' : './schema.json';
  let res: Response;
  try { res = await fetchImpl(url, { headers: { accept: 'application/json' } }); }
  catch (e) { throw { kind: 'network', message: `Could not load ${url}: ${(e as Error).message}` } satisfies LoadError; }
  if (!res.ok) {
    let body: { message?: string; hint?: string } = {};
    try { body = await res.json(); } catch { /* non-JSON error body */ }
    throw { kind: 'server', message: body.message ?? `${url} returned ${res.status}`, hint: body.hint } satisfies LoadError;
  }
  let json: unknown;
  try { json = await res.json(); } catch (e) { throw { kind: 'invalid', message: `${url} is not valid JSON: ${(e as Error).message}` } satisfies LoadError; }
  try { return parseDocument(json); }
  catch (e) {
    const details = e instanceof ZodError ? e.issues.slice(0, 20).map((i) => `${i.path.join('.')}: ${i.message}`) : [String(e)];
    throw { kind: 'invalid', message: `${url} is not a verdant schema document`, details } satisfies LoadError;
  }
}

export function useSchemaDocument() {
  const config = useRuntimeConfig();
  const mode = (config.public.mode === 'live' ? 'live' : 'static') as 'static' | 'live';
  const doc = useState<SchemaDocument | null>('schemaDocument', () => null);
  const error = useState<LoadError | null>('schemaError', () => null);
  const loading = useState('schemaLoading', () => false);
  async function reload() {
    loading.value = true; error.value = null;
    try { doc.value = await loadDocument(fetch, mode); }
    catch (e) { error.value = e as LoadError; }
    finally { loading.value = false; }
  }
  if (!doc.value && !loading.value && import.meta.client) void reload();
  return { doc, error, loading, mode, reload };
}
```

`apps/explorer/app/components/ErrorPanel.vue`:
```vue
<script setup lang="ts">
import type { LoadError } from '~/composables/useSchemaDocument';
defineProps<{ error: LoadError }>();
defineEmits<{ retry: [] }>();
const hints: Record<LoadError['kind'], string> = {
  network: 'In static mode, schema.json must sit next to index.html. In live mode, the server must be running.',
  invalid: 'Regenerate the file with `verdant extract`.',
  server: 'Check DATABASE_URL, network access to the database, and that the user can read pg_catalog.',
};
</script>
<template>
  <section class="error-panel" role="alert">
    <h1>verdant could not load the schema</h1>
    <p class="message">{{ error.message }}</p>
    <p class="hint">{{ error.hint ?? hints[error.kind] }}</p>
    <ul v-if="error.details?.length"><li v-for="d in error.details" :key="d"><code>{{ d }}</code></li></ul>
    <button type="button" @click="$emit('retry')">Try again</button>
  </section>
</template>
<style scoped>
.error-panel { max-width: 40rem; margin: 10vh auto; padding: 1.5rem; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); }
.message { font-weight: 600; } .hint { color: var(--text-muted); }
</style>
```

`apps/explorer/app/app.vue`:
```vue
<template><NuxtPage /></template>
```

`apps/explorer/app/pages/index.vue` (grows in later tasks):
```vue
<script setup lang="ts">
const { doc, error, loading, reload } = useSchemaDocument();
</script>
<template>
  <main class="app">
    <ErrorPanel v-if="error" :error="error" @retry="reload" />
    <p v-else-if="loading || !doc" class="loading">Loading schema…</p>
    <div v-else class="loaded">{{ doc.catalog.database.name }}: {{ doc.catalog.tables.length }} tables</div>
  </main>
</template>
```

`apps/explorer/app/assets/css/main.css` (design tokens; the full palette is finalized in Task 5):
```css
:root {
  color-scheme: light dark;
  --font-ui: 'Inter Variable', system-ui, sans-serif;
  --font-mono: 'JetBrains Mono Variable', ui-monospace, monospace;
  --bg: #f6f7f9; --surface: #ffffff; --border: #d9dde3; --text: #1c2026; --text-muted: #5d6673;
  --accent: #2f6fed; --accent-soft: #dbe6ff; --edge: #8a93a0; --edge-faded: #c9ced6;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) { --bg: #14171b; --surface: #1c2026; --border: #2c323a; --text: #e6e9ee; --text-muted: #9aa3ad; --accent: #7fa6ff; --accent-soft: #233559; --edge: #7b8591; --edge-faded: #3a414a; }
}
:root[data-theme="dark"] { --bg: #14171b; --surface: #1c2026; --border: #2c323a; --text: #e6e9ee; --text-muted: #9aa3ad; --accent: #7fa6ff; --accent-soft: #233559; --edge: #7b8591; --edge-faded: #3a414a; }
html, body { margin: 0; height: 100%; background: var(--bg); color: var(--text); font-family: var(--font-ui); font-size: 14px; }
.app { height: 100vh; display: grid; grid-template-rows: auto 1fr auto; grid-template-columns: auto 1fr auto; }
code, .mono { font-family: var(--font-mono); }
```

- [ ] **Step 5: Run tests and dev server**

Run: `pnpm --filter @verdant/explorer test` → Expected: 5 passed.
Run: `cp packages/core/fixtures/tiny.json apps/explorer/public/schema.json && pnpm --filter @verdant/explorer dev` → open http://localhost:3000 and confirm "tiny: 7 tables" renders; stop the server.

- [ ] **Step 6: Commit**

```bash
git add apps/explorer pnpm-lock.yaml && git commit -m "feat(explorer): Nuxt scaffold with static/live document loading and error panel"
```

---

### Task 2: Live-mode server routes

**Files:**
- Create: `apps/explorer/server/api/schema.get.ts`, `apps/explorer/server/api/schema/refresh.post.ts`, `apps/explorer/server/utils/schemaCache.ts`
- Test: `apps/explorer/test/schemaCache.test.ts`

**Interfaces:**
- Produces: `getCachedDocument(loader: () => Promise<SchemaDocument>, ttlMs: number, now = Date.now): Promise<SchemaDocument>`, `invalidateCache()`. Route `GET /api/schema` → document JSON or `{ statusCode: 500, message, hint }`. Route `POST /api/schema/refresh` → `{ ok: true }`.

- [ ] **Step 1: Test the cache**

```ts
import { describe, it, expect } from 'vitest';
import { getCachedDocument, invalidateCache, sanitizeDbError } from '../server/utils/schemaCache';

describe('schemaCache', () => {
  it('loads once within the TTL and again after it', async () => {
    invalidateCache();
    let calls = 0; let t = 1000;
    const loader = async () => { calls++; return { version: 1 } as never; };
    await getCachedDocument(loader, 5000, () => t); await getCachedDocument(loader, 5000, () => t + 100);
    expect(calls).toBe(1);
    t += 6000; await getCachedDocument(loader, 5000, () => t);
    expect(calls).toBe(2);
  });
  it('invalidate forces a reload', async () => {
    invalidateCache(); let calls = 0;
    const loader = async () => { calls++; return { version: 1 } as never; };
    await getCachedDocument(loader, 5000); invalidateCache(); await getCachedDocument(loader, 5000);
    expect(calls).toBe(2);
  });
  it('sanitizeDbError strips credentials', () => {
    expect(sanitizeDbError(new Error('connect to postgres://u:secret@host:5432/db failed'))).toBe('connect to postgres://***@host:5432/db failed');
  });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`apps/explorer/server/utils/schemaCache.ts`:
```ts
import type { SchemaDocument } from '@verdant/core';
let cached: { doc: SchemaDocument; at: number } | null = null;
let inflight: Promise<SchemaDocument> | null = null;

export async function getCachedDocument(loader: () => Promise<SchemaDocument>, ttlMs: number, now: () => number = Date.now): Promise<SchemaDocument> {
  if (cached && now() - cached.at < ttlMs) return cached.doc;
  if (!inflight) inflight = loader().then((doc) => { cached = { doc, at: now() }; return doc; }).finally(() => { inflight = null; });
  return inflight;
}
export function invalidateCache(): void { cached = null; }
export function sanitizeDbError(e: unknown): string { return String((e as Error)?.message ?? e).replace(/:\/\/[^@\s]+@/g, '://***@'); }
```

`apps/explorer/server/api/schema.get.ts`:
```ts
import { buildDocumentFromCatalog, extractLive } from '@verdant/core';
import { getCachedDocument, sanitizeDbError } from '../utils/schemaCache';

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event);
  const url = config.databaseUrl || process.env['DATABASE_URL'];
  if (!url) throw createError({ statusCode: 500, message: 'DATABASE_URL is not set', data: { hint: 'Start with DATABASE_URL=postgres://... or use static mode.' } });
  try {
    return await getCachedDocument(async () => buildDocumentFromCatalog(await extractLive(url)), Number(config.cacheTtlSeconds) * 1000);
  } catch (e) {
    throw createError({ statusCode: 500, message: sanitizeDbError(e), data: { hint: 'Check the connection string, network access, and that the role can read pg_catalog.' } });
  }
});
```

`apps/explorer/server/api/schema/refresh.post.ts`:
```ts
import { invalidateCache } from '../../utils/schemaCache';
export default defineEventHandler(() => { invalidateCache(); return { ok: true }; });
```

Nitro serializes `createError` as `{ statusCode, message, data }`; update `loadDocument` in Task 1 to read `body.hint ?? body.data?.hint` so the hint reaches the panel. Add that line and a test case for the nested shape.

- [ ] **Step 4: Run tests; manual check**

Run: `pnpm --filter @verdant/explorer test` → PASS.
Manual: `NUXT_PUBLIC_MODE=live DATABASE_URL=postgres://... pnpm --filter @verdant/explorer dev` against any local Postgres and confirm the table count renders; with a wrong password confirm the error panel shows a message without the password.

- [ ] **Step 5: Commit**

```bash
git add apps/explorer && git commit -m "feat(explorer): live-mode /api/schema with TTL cache and refresh"
```

---

### Task 3: View state in the URL

**Files:**
- Create: `apps/explorer/app/composables/useViewState.ts`, `apps/explorer/app/utils/viewState.ts`
- Test: `apps/explorer/test/viewState.test.ts`

**Interfaces:**
- Produces: `ViewState { view: 'map'|'focus'; t: string|null; d: 1|2|3; sel: string|null; c: string|null; path: [string,string]|null; pi: number; audit: boolean; junction: boolean; views: boolean; q: string|null }`; `DEFAULT_VIEW: ViewState`; `parseViewState(query: Record<string, unknown>, known: { tables: Set<string>; clusters: Set<string> }): { state: ViewState; notices: string[] }`; `serializeViewState(state): Record<string,string>` (omits defaults); `useViewState()` → `{ state: ComputedRef<ViewState>; notices: Ref<string[]>; update(patch: Partial<ViewState>, opts?: { replace?: boolean }): void; focus(tableId): void; toMap(): void }`.

- [ ] **Step 1: Tests**

```ts
import { describe, it, expect } from 'vitest';
import { parseViewState, serializeViewState, DEFAULT_VIEW } from '../app/utils/viewState';

const known = { tables: new Set(['app.users', 'app.teams']), clusters: new Set(['app']) };

describe('viewState', () => {
  it('defaults to the map', () => {
    expect(parseViewState({}, known).state).toEqual(DEFAULT_VIEW);
  });
  it('parses a focus URL', () => {
    const { state, notices } = parseViewState({ view: 'focus', t: 'app.users', d: '2', audit: '0', junction: '1', sel: 'app.users.email' }, known);
    expect(state).toMatchObject({ view: 'focus', t: 'app.users', d: 2, audit: false, junction: true, sel: 'app.users.email' });
    expect(notices).toEqual([]);
  });
  it('falls back to the map with a notice on an unknown table (Review Focus 4)', () => {
    const { state, notices } = parseViewState({ view: 'focus', t: 'app.nope' }, known);
    expect(state.view).toBe('map'); expect(state.t).toBeNull();
    expect(notices[0]).toMatch(/app\.nope/);
  });
  it('clamps depth and ignores junk', () => {
    expect(parseViewState({ view: 'focus', t: 'app.users', d: '9' }, known).state.d).toBe(3);
    expect(parseViewState({ view: 'banana' }, known).state.view).toBe('map');
  });
  it('parses and validates path', () => {
    expect(parseViewState({ path: 'app.users,app.teams', pi: '1' }, known).state).toMatchObject({ path: ['app.users', 'app.teams'], pi: 1 });
    expect(parseViewState({ path: 'app.users,app.zzz' }, known).state.path).toBeNull();
  });
  it('serializes only non-default fields and round-trips', () => {
    const s = { ...DEFAULT_VIEW, view: 'focus' as const, t: 'app.users', d: 2 as const, audit: false };
    const q = serializeViewState(s);
    expect(q).toEqual({ view: 'focus', t: 'app.users', d: '2', audit: '0' });
    expect(parseViewState(q, known).state).toEqual(s);
  });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`apps/explorer/app/utils/viewState.ts`:
```ts
export interface ViewState { view: 'map' | 'focus'; t: string | null; d: 1 | 2 | 3; sel: string | null; c: string | null; path: [string, string] | null; pi: number; audit: boolean; junction: boolean; views: boolean; q: string | null }
export const DEFAULT_VIEW: ViewState = { view: 'map', t: null, d: 1, sel: null, c: null, path: null, pi: 0, audit: true, junction: false, views: true, q: null };

const str = (v: unknown): string | null => (typeof v === 'string' && v.length ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : null);
const bool = (v: unknown, dflt: boolean): boolean => { const s = str(v); return s === null ? dflt : s !== '0'; };

export function parseViewState(query: Record<string, unknown>, known: { tables: Set<string>; clusters: Set<string> }): { state: ViewState; notices: string[] } {
  const notices: string[] = [];
  const s: ViewState = { ...DEFAULT_VIEW };
  const t = str(query['t']);
  if (t && known.tables.has(t)) s.t = t; else if (t) notices.push(`Table "${t}" is not in this schema; showing the map.`);
  s.view = str(query['view']) === 'focus' && s.t ? 'focus' : 'map';
  const d = Number(str(query['d']) ?? 1); s.d = (Number.isFinite(d) ? Math.min(3, Math.max(1, Math.round(d))) : 1) as 1 | 2 | 3;
  s.sel = str(query['sel']);
  const c = str(query['c']); s.c = c && known.clusters.has(c) ? c : null;
  const p = str(query['path'])?.split(',');
  if (p && p.length === 2 && known.tables.has(p[0]!) && known.tables.has(p[1]!)) s.path = [p[0]!, p[1]!]; else if (p) notices.push('Path endpoints are not in this schema.');
  const pi = Number(str(query['pi']) ?? 0); s.pi = Number.isFinite(pi) && pi >= 0 ? Math.floor(pi) : 0;
  s.audit = bool(query['audit'], true); s.junction = bool(query['junction'], false); s.views = bool(query['views'], true);
  s.q = str(query['q']);
  return { state: s, notices };
}

export function serializeViewState(s: ViewState): Record<string, string> {
  const q: Record<string, string> = {};
  if (s.view !== 'map') q['view'] = s.view;
  if (s.t) q['t'] = s.t;
  if (s.d !== 1) q['d'] = String(s.d);
  if (s.sel) q['sel'] = s.sel;
  if (s.c) q['c'] = s.c;
  if (s.path) q['path'] = s.path.join(',');
  if (s.pi) q['pi'] = String(s.pi);
  if (!s.audit) q['audit'] = '0';
  if (s.junction) q['junction'] = '1';
  if (!s.views) q['views'] = '0';
  if (s.q) q['q'] = s.q;
  return q;
}
```

`apps/explorer/app/composables/useViewState.ts`:
```ts
import { parseViewState, serializeViewState, type ViewState } from '~/utils/viewState';

export function useViewState() {
  const route = useRoute(); const router = useRouter();
  const { doc } = useSchemaDocument();
  const known = computed(() => ({ tables: new Set(doc.value?.catalog.tables.map((t) => t.id) ?? []), clusters: new Set(doc.value?.analysis.clusters.map((c) => c.id) ?? []) }));
  const parsed = computed(() => parseViewState(route.query as Record<string, unknown>, known.value));
  const state = computed(() => parsed.value.state);
  const notices = computed(() => parsed.value.notices);
  function update(patch: Partial<ViewState>, opts: { replace?: boolean } = {}) {
    const next = { ...state.value, ...patch };
    const query = serializeViewState(next);
    void (opts.replace ? router.replace({ query }) : router.push({ query }));
  }
  function focus(tableId: string) { update({ view: 'focus', t: tableId, sel: tableId, c: null }); }
  function toMap() { update({ view: 'map', t: null, sel: null }); }
  return { state, notices, update, focus, toMap };
}
```

- [ ] **Step 4: Run, expect PASS. Commit**

```bash
git add apps/explorer && git commit -m "feat(explorer): URL-backed view state with validation and notices"
```

---

### Task 4: Layout worker and client

**Files:**
- Create: `apps/explorer/app/workers/layout.worker.ts`, `apps/explorer/app/utils/layoutClient.ts`, `apps/explorer/app/utils/layoutTypes.ts`
- Test: `apps/explorer/test/layoutClient.test.ts`

**Interfaces:**
- `layoutTypes.ts`: `LayoutRequest = { id: string; graph: ElkNode }` (ELK JSON), `LayoutResult = { id: string; graph: ElkNode; ms: number; fallback: boolean }`. Re-exports `ElkNode`, `ElkExtendedEdge` types from elkjs.
- `layoutClient.ts`: `createLayoutClient(makeWorker: () => Worker, gridFallback: (g: ElkNode) => ElkNode): { layout(req: LayoutRequest): Promise<LayoutResult>; dispose(): void }`. Resolves with `fallback: true` using `gridFallback` if the worker errors or fails to post within 20 s. `gridLayout(graph): ElkNode` places top-level children on a grid by index with straight edges (no sections), used as the fallback.
- Worker protocol: main posts `{ id, graph }`; worker posts `{ id, graph, ms }` or `{ id, error }`.

- [ ] **Step 1: Test the client with a fake worker**

```ts
import { describe, it, expect } from 'vitest';
import { createLayoutClient, gridLayout } from '../app/utils/layoutClient';

class FakeWorker extends EventTarget {
  onmessage: ((e: MessageEvent) => void) | null = null; onerror: ((e: Event) => void) | null = null;
  constructor(private behaviour: 'ok' | 'error' | 'crash') { super(); }
  postMessage(msg: { id: string; graph: unknown }) {
    setTimeout(() => {
      if (this.behaviour === 'ok') this.onmessage?.({ data: { id: msg.id, graph: { ...(msg.graph as object), children: [{ id: 'a', x: 1, y: 2, width: 10, height: 10 }] }, ms: 3 } } as MessageEvent);
      else if (this.behaviour === 'error') this.onmessage?.({ data: { id: msg.id, error: 'boom' } } as MessageEvent);
      else this.onerror?.(new Event('error'));
    }, 0);
  }
  terminate() {}
}
const graph = { id: 'root', children: [{ id: 'a', width: 10, height: 10 }, { id: 'b', width: 10, height: 10 }], edges: [{ id: 'e', sources: ['a'], targets: ['b'] }] };

describe('layoutClient', () => {
  it('returns the worker result', async () => {
    const c = createLayoutClient(() => new FakeWorker('ok') as unknown as Worker, gridLayout);
    const r = await c.layout({ id: 'x', graph });
    expect(r.fallback).toBe(false); expect(r.graph.children?.[0]?.x).toBe(1);
  });
  it('falls back to a grid when the worker reports an error', async () => {
    const c = createLayoutClient(() => new FakeWorker('error') as unknown as Worker, gridLayout);
    const r = await c.layout({ id: 'x', graph });
    expect(r.fallback).toBe(true); expect(r.graph.children?.[1]?.x).toBeGreaterThan(0);
  });
  it('falls back when the worker crashes (Review Focus 5)', async () => {
    const c = createLayoutClient(() => new FakeWorker('crash') as unknown as Worker, gridLayout);
    const r = await c.layout({ id: 'x', graph });
    expect(r.fallback).toBe(true);
  });
  it('gridLayout is deterministic and non-overlapping', () => {
    const g = gridLayout({ id: 'r', children: Array.from({ length: 10 }, (_, i) => ({ id: `n${i}`, width: 100, height: 50 })) });
    const boxes = g.children!.map((c) => [c.x!, c.y!, c.width!, c.height!]);
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const [ax, ay, aw, ah] = boxes[i]!; const [bx, by, bw, bh] = boxes[j]!;
      expect(ax + aw <= bx || bx + bw <= ax || ay + ah <= by || by + bh <= ay).toBe(true);
    }
  });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`apps/explorer/app/utils/layoutTypes.ts`:
```ts
import type { ElkNode, ElkExtendedEdge, ElkPort } from 'elkjs/lib/elk-api';
export type { ElkNode, ElkExtendedEdge, ElkPort };
export interface LayoutRequest { id: string; graph: ElkNode }
export interface LayoutResult { id: string; graph: ElkNode; ms: number; fallback: boolean }
```

`apps/explorer/app/workers/layout.worker.ts`:
```ts
import ELK from 'elkjs/lib/elk.bundled.js';
import type { LayoutRequest } from '../utils/layoutTypes';
const elk = new ELK();
self.onmessage = async (e: MessageEvent<LayoutRequest>) => {
  const { id, graph } = e.data; const t0 = performance.now();
  try { const out = await elk.layout(graph); self.postMessage({ id, graph: out, ms: performance.now() - t0 }); }
  catch (err) { self.postMessage({ id, error: (err as Error).message }); }
};
```

`apps/explorer/app/utils/layoutClient.ts`:
```ts
import type { ElkNode, LayoutRequest, LayoutResult } from './layoutTypes';

export function gridLayout(graph: ElkNode): ElkNode {
  const children = graph.children ?? [];
  const cols = Math.max(1, Math.ceil(Math.sqrt(children.length)));
  const colW = Math.max(...children.map((c) => c.width ?? 100), 100) + 60;
  const rowH = Math.max(...children.map((c) => c.height ?? 40), 40) + 60;
  return { ...graph, children: children.map((c, i) => ({ ...c, x: (i % cols) * colW, y: Math.floor(i / cols) * rowH })), edges: (graph.edges ?? []).map((e) => ({ ...e, sections: undefined })) };
}

export function createLayoutClient(makeWorker: () => Worker, fallback: (g: ElkNode) => ElkNode, timeoutMs = 20_000) {
  let worker: Worker | null = null; let broken = false;
  const pending = new Map<string, { req: LayoutRequest; resolve: (r: LayoutResult) => void; timer: ReturnType<typeof setTimeout> }>();
  function failAll(reason: string) {
    broken = true; worker?.terminate(); worker = null;
    for (const [id, p] of pending) { clearTimeout(p.timer); p.resolve({ id, graph: fallback(p.req.graph), ms: 0, fallback: true }); console.warn(`layout worker unavailable (${reason}); using grid fallback`); }
    pending.clear();
  }
  function ensure(): Worker | null {
    if (broken) return null;
    if (!worker) {
      try { worker = makeWorker(); } catch (e) { failAll((e as Error).message); return null; }
      worker.onmessage = (e: MessageEvent<{ id: string; graph?: ElkNode; ms?: number; error?: string }>) => {
        const p = pending.get(e.data.id); if (!p) return; pending.delete(e.data.id); clearTimeout(p.timer);
        if (e.data.error || !e.data.graph) p.resolve({ id: e.data.id, graph: fallback(p.req.graph), ms: 0, fallback: true });
        else p.resolve({ id: e.data.id, graph: e.data.graph, ms: e.data.ms ?? 0, fallback: false });
      };
      worker.onerror = () => failAll('worker error');
    }
    return worker;
  }
  return {
    layout(req: LayoutRequest): Promise<LayoutResult> {
      return new Promise((resolve) => {
        const w = ensure();
        if (!w) return resolve({ id: req.id, graph: fallback(req.graph), ms: 0, fallback: true });
        const timer = setTimeout(() => { pending.delete(req.id); resolve({ id: req.id, graph: fallback(req.graph), ms: 0, fallback: true }); }, timeoutMs);
        pending.set(req.id, { req, resolve, timer });
        w.postMessage(req);
      });
    },
    dispose() { worker?.terminate(); worker = null; pending.clear(); },
  };
}

/** Production factory: Vite bundles the module worker. */
export function makeLayoutWorker(): Worker {
  return new Worker(new URL('../workers/layout.worker.ts', import.meta.url), { type: 'module' });
}
```

Composable `useLayoutClient()` (same file or `composables/useLayoutClient.ts`): a singleton `createLayoutClient(makeLayoutWorker, gridLayout)` stored in `useState` is not serializable; keep it in a module-level variable guarded by `import.meta.client`.

- [ ] **Step 4: Run tests, then a real-worker smoke check**

Run: `pnpm --filter @verdant/explorer test` → PASS.
Smoke: temporarily call `layout()` from `index.vue` on a 3-node graph and log `ms` in the browser console under `pnpm dev`; confirm it is not the fallback. Remove the temporary call.

- [ ] **Step 5: Commit**

```bash
git add apps/explorer && git commit -m "feat(explorer): ELK layout worker with grid fallback client"
```

---

### Task 5: Table geometry, design tokens and cluster palette

**Files:**
- Create: `apps/explorer/app/utils/geometry.ts`, `apps/explorer/app/utils/palette.ts`
- Modify: `apps/explorer/app/assets/css/main.css`
- Test: `apps/explorer/test/geometry.test.ts`

**Interfaces:**
- `geometry.ts`: constants `HEADER_H = 34`, `ROW_H = 22`, `CHAR_W = 7.4`, `PAD_X = 28`, `MIN_W = 190`, `MAX_W = 360`, `FOLD_AFTER = 20`, `STUB = 14`; `tableSize(table, columns, opts: { folded: boolean }): { width; height; shownColumns: Column[]; foldedCount }`; `rowCenterY(index): number` (= HEADER_H + index * ROW_H + ROW_H / 2).
- `palette.ts`: `clusterHue(clusterId: string, allClusterIds: string[]): string` returns a CSS color from a fixed 12-colour muted categorical palette (two variants: light and dark via CSS variables `--c0`…`--c11`); deterministic by sorted index.

- [ ] **Step 1: Tests**

```ts
import { describe, it, expect } from 'vitest';
import { tableSize, rowCenterY, HEADER_H, ROW_H, FOLD_AFTER } from '../app/utils/geometry';
import { clusterHue } from '../app/utils/palette';

const col = (name: string, type = 'integer') => ({ table: 't', ordinal: 1, name, type, nullable: true, default: null, identity: null, generated: null, comment: null, sequence: null });
const table = { id: 'p.t', schema: 'p', name: 't', kind: 'table' as const, comment: null, rowEstimate: null, sizeBytes: null, partitionOf: null, partitionBound: null, inherits: [] };

describe('tableSize', () => {
  it('height grows by ROW_H per column; zero columns gives the header only (Review Focus 2)', () => {
    expect(tableSize(table, [], { folded: true }).height).toBe(HEADER_H);
    expect(tableSize(table, [col('a'), col('b')], { folded: true }).height).toBe(HEADER_H + 2 * ROW_H);
  });
  it('folds beyond FOLD_AFTER and adds a fold row', () => {
    const cols = Array.from({ length: 30 }, (_, i) => col(`c${i}`));
    const s = tableSize(table, cols, { folded: true });
    expect(s.shownColumns).toHaveLength(FOLD_AFTER); expect(s.foldedCount).toBe(10); expect(s.height).toBe(HEADER_H + (FOLD_AFTER + 1) * ROW_H);
    expect(tableSize(table, cols, { folded: false }).shownColumns).toHaveLength(30);
  });
  it('width follows the longest row within bounds', () => {
    expect(tableSize(table, [col('a')], { folded: true }).width).toBe(190);
    expect(tableSize(table, [col('a_very_long_column_name_indeed_yes', 'timestamp with time zone')], { folded: true }).width).toBeLessThanOrEqual(360);
  });
  it('rowCenterY', () => { expect(rowCenterY(0)).toBe(HEADER_H + ROW_H / 2); });
});
describe('clusterHue', () => {
  it('is stable by sorted position and cycles after 12', () => {
    const ids = ['b', 'a', 'c'];
    expect(clusterHue('a', ids)).toBe('var(--c0)'); expect(clusterHue('c', ids)).toBe('var(--c2)');
    expect(clusterHue('m', Array.from({ length: 13 }, (_, i) => String.fromCharCode(97 + i)))).toBe('var(--c0)');
  });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`apps/explorer/app/utils/geometry.ts`:
```ts
import type { Column, Table } from '@verdant/core';
export const HEADER_H = 34, ROW_H = 22, CHAR_W = 7.4, PAD_X = 28, MIN_W = 190, MAX_W = 360, FOLD_AFTER = 20, STUB = 14, GLYPH_W = 18;

export function tableSize(table: Table, columns: Column[], opts: { folded: boolean }) {
  const fold = opts.folded && columns.length > FOLD_AFTER;
  const shownColumns = fold ? columns.slice(0, FOLD_AFTER) : columns;
  const foldedCount = fold ? columns.length - FOLD_AFTER : 0;
  const rowLen = Math.max(table.name.length + 4, ...shownColumns.map((c) => c.name.length + 2 + c.type.length));
  const width = Math.round(Math.min(MAX_W, Math.max(MIN_W, rowLen * CHAR_W + PAD_X + GLYPH_W)));
  const height = HEADER_H + (shownColumns.length + (fold ? 1 : 0)) * ROW_H;
  return { width, height, shownColumns, foldedCount };
}
export function rowCenterY(index: number): number { return HEADER_H + index * ROW_H + ROW_H / 2; }
```

`apps/explorer/app/utils/palette.ts`:
```ts
export const PALETTE_SIZE = 12;
export function clusterHue(clusterId: string, allClusterIds: string[]): string {
  const i = [...allClusterIds].sort().indexOf(clusterId);
  return `var(--c${(i < 0 ? 0 : i) % PALETTE_SIZE})`;
}
```

Append to `main.css` (muted categorical, AA against both surfaces when used as a 4px header stripe plus a tinted fill at 12% alpha; text is never drawn in these colours):
```css
:root { --c0:#4f7cc7; --c1:#3f9a7a; --c2:#c97b3a; --c3:#8e67c6; --c4:#c44f6e; --c5:#3b9bb5; --c6:#8a9a2e; --c7:#b4692a; --c8:#5a6fb5; --c9:#2f8f8f; --c10:#a85797; --c11:#6f8c3a; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --c0:#7fa3e0; --c1:#6cc3a4; --c2:#e39b5e; --c3:#b494e0; --c4:#e07a94; --c5:#6fc0d6; --c6:#b3c25a; --c7:#d68d55; --c8:#8c9ddb; --c9:#5fb8b8; --c10:#cc86bd; --c11:#9db562; } }
:root[data-theme="dark"] { --c0:#7fa3e0; --c1:#6cc3a4; --c2:#e39b5e; --c3:#b494e0; --c4:#e07a94; --c5:#6fc0d6; --c6:#b3c25a; --c7:#d68d55; --c8:#8c9ddb; --c9:#5fb8b8; --c10:#cc86bd; --c11:#9db562; }
```

- [ ] **Step 4: Run, expect PASS. Commit**

```bash
git add apps/explorer && git commit -m "feat(explorer): deterministic table geometry and cluster palette"
```

---

### Task 6: Focus layout request builder and result mapping

**Files:**
- Create: `apps/explorer/app/utils/focusLayout.ts`
- Test: `apps/explorer/test/focusLayout.test.ts`

**Interfaces:**
- `buildFocusGraph(doc, nb: Neighborhood, opts: { folded: Set<string> /* tables shown unfolded are NOT in this set */; previous?: Map<string, {x:number;y:number}> }): { graph: ElkNode; meta: FocusMeta }` where `FocusMeta = { tables: Map<string, { width; height; shownColumns: Column[]; foldedCount; rowIndex: Map<string, number> }>; edges: Map<string, EdgeMeta> }` and `EdgeMeta = { kind: 'fk' | 'junction' | 'view' | 'partition' | 'inherit'; from: string; to: string; fromColumn?: string; toColumn?: string; rel?: Relationship; selfLoop: boolean }`.
- `applyFocusLayout(result: ElkNode, meta: FocusMeta): FocusScene` where `FocusScene = { nodes: Array<{ id; x; y; width; height }>; edges: Array<{ id; points: Array<{x;y}>; meta: EdgeMeta }>; bounds: { x; y; width; height } }`. Self-loop edges get synthesized points (right-side loop) here, not from ELK.
- Edge direction in ELK: `sources: [referencedTable:pkPort]`, `targets: [referencingTable:fkPort]`, so layered direction RIGHT puts parents left of children.

- [ ] **Step 1: Tests**

```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument, neighborhood } from '@verdant/core';
import { buildFocusGraph, applyFocusLayout } from '../app/utils/focusLayout';
import { gridLayout } from '../app/utils/layoutClient';

const doc = parseDocument(JSON.parse(readFileSync(new URL('../../../packages/core/fixtures/tiny.json', import.meta.url), 'utf8')));
const nbOpts = { depth: 1 as const, cap: 40, hidden: new Set<string>(), includeAudit: true, collapseJunctions: false };

describe('buildFocusGraph', () => {
  it('creates one node per table with ports on FK/PK rows and layered RIGHT options', () => {
    const nb = neighborhood(doc, 'app.users', nbOpts);
    const { graph, meta } = buildFocusGraph(doc, nb, { folded: new Set(nb.tables) });
    expect(graph.layoutOptions?.['elk.algorithm']).toBe('layered');
    expect(graph.layoutOptions?.['elk.direction']).toBe('RIGHT');
    expect(graph.children?.map((c) => c.id).sort()).toEqual([...nb.tables].sort());
    const users = graph.children!.find((c) => c.id === 'app.users')!;
    expect(users.layoutOptions?.['elk.portConstraints']).toBe('FIXED_POS');
    const pkPort = users.ports!.find((p) => p.id === 'app.users|id|out')!;
    expect(pkPort.x).toBe(users.width); // east side
    const teams = graph.children!.find((c) => c.id === 'app.teams')!;
    expect(teams.ports!.find((p) => p.id === 'app.teams|owner_id|in')!.x).toBe(0); // west side
    const e = graph.edges!.find((e) => e.id === 'app.teams.teams_owner_fk')!;
    expect(e.sources).toEqual(['app.users|id|out']); expect(e.targets).toEqual(['app.teams|owner_id|in']);
    expect(meta.edges.get(e.id)?.kind).toBe('fk');
  });
  it('self-referencing FK is kept out of ELK edges and flagged selfLoop', () => {
    const nb = neighborhood(doc, 'app.projects', nbOpts);
    const { graph, meta } = buildFocusGraph(doc, nb, { folded: new Set() });
    expect(graph.edges!.some((e) => e.id === 'app.projects.projects_parent_fk')).toBe(false);
    expect(meta.edges.get('app.projects.projects_parent_fk')?.selfLoop).toBe(true);
  });
  it('junction collapse yields a junction edge between left and right', () => {
    const nb = neighborhood(doc, 'app.users', { ...nbOpts, collapseJunctions: true });
    const { graph, meta } = buildFocusGraph(doc, nb, { folded: new Set() });
    const j = graph.edges!.find((e) => e.id === 'junction:app.memberships')!;
    expect(j).toBeTruthy(); expect(meta.edges.get(j.id)?.kind).toBe('junction');
  });
  it('view dependencies become dashed view edges when views are shown', () => {
    const nb = neighborhood(doc, 'app.tasks', nbOpts);
    const { meta } = buildFocusGraph(doc, nb, { folded: new Set(), includeViews: true });
    expect([...meta.edges.values()].some((e) => e.kind === 'view' && e.from === 'app.open_tasks')).toBe(true);
  });
  it('skips relationships whose tables are missing (Review Focus 1) and keeps mutual FKs distinct (Review Focus 3)', () => {
    const d2 = structuredClone(doc);
    d2.analysis.relationships.push({ id: 'x', from: 'app.users', fromColumns: ['id'], to: 'gone.t', toColumns: ['id'], fromCardinality: 'many', fromOptional: false, audit: false });
    d2.analysis.relationships.push({ id: 'app.users.mutual', from: 'app.users', fromColumns: ['id'], to: 'app.profiles', toColumns: ['user_id'], fromCardinality: 'one', fromOptional: false, audit: false });
    const nb = neighborhood(d2, 'app.users', nbOpts);
    const { graph } = buildFocusGraph(d2, nb, { folded: new Set() });
    expect(graph.edges!.some((e) => e.id === 'x')).toBe(false);
    const ids = graph.edges!.filter((e) => e.id.includes('profiles') || e.id.includes('mutual')).map((e) => e.id);
    expect(new Set(ids).size).toBe(2);
  });
  it('zero-column table has no ports (Review Focus 2)', () => {
    const d2 = structuredClone(doc);
    d2.catalog.tables.push({ id: 'app.empty', schema: 'app', name: 'empty', kind: 'table', comment: null, rowEstimate: null, sizeBytes: null, partitionOf: null, partitionBound: null, inherits: [] });
    const nb = { tables: ['app.empty'], relationships: [], truncated: {}, junctionEdges: [] };
    const { graph } = buildFocusGraph(d2, nb, { folded: new Set() });
    expect(graph.children![0]!.ports ?? []).toHaveLength(0);
    expect(graph.children![0]!.height).toBe(34);
  });
  it('previous positions are passed as interactive hints', () => {
    const nb = neighborhood(doc, 'app.users', nbOpts);
    const { graph } = buildFocusGraph(doc, nb, { folded: new Set(), previous: new Map([['app.users', { x: 100, y: 200 }]]) });
    expect(graph.layoutOptions?.['elk.layered.crossingMinimization.strategy']).toBe('INTERACTIVE');
    expect(graph.children!.find((c) => c.id === 'app.users')).toMatchObject({ x: 100, y: 200 });
  });
});

describe('applyFocusLayout', () => {
  it('maps a laid-out graph to a scene with bounds and self-loop points', () => {
    const nb = neighborhood(doc, 'app.projects', nbOpts);
    const { graph, meta } = buildFocusGraph(doc, nb, { folded: new Set() });
    const scene = applyFocusLayout(gridLayout(graph), meta);
    expect(scene.nodes.length).toBe(nb.tables.length);
    const loop = scene.edges.find((e) => e.id === 'app.projects.projects_parent_fk')!;
    expect(loop.points.length).toBeGreaterThanOrEqual(4);
    expect(scene.bounds.width).toBeGreaterThan(0);
  });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`apps/explorer/app/utils/focusLayout.ts`:
```ts
import type { Column, Neighborhood, Relationship, SchemaDocument } from '@verdant/core';
import type { ElkNode, ElkExtendedEdge, ElkPort } from './layoutTypes';
import { tableSize, rowCenterY, STUB, ROW_H } from './geometry';

export interface EdgeMeta { kind: 'fk' | 'junction' | 'view' | 'partition' | 'inherit'; from: string; to: string; fromColumn?: string; toColumn?: string; rel?: Relationship; selfLoop: boolean; junction?: string }
export interface TableMeta { width: number; height: number; shownColumns: Column[]; foldedCount: number; rowIndex: Map<string, number> }
export interface FocusMeta { tables: Map<string, TableMeta>; edges: Map<string, EdgeMeta> }
export interface FocusScene { nodes: Array<{ id: string; x: number; y: number; width: number; height: number }>; edges: Array<{ id: string; points: Array<{ x: number; y: number }>; meta: EdgeMeta }>; bounds: { x: number; y: number; width: number; height: number } }

const BASE_OPTIONS: Record<string, string> = {
  'elk.algorithm': 'layered', 'elk.direction': 'RIGHT', 'elk.edgeRouting': 'ORTHOGONAL',
  'elk.layered.spacing.nodeNodeBetweenLayers': '90', 'elk.spacing.nodeNode': '36', 'elk.spacing.edgeNode': '24', 'elk.spacing.edgeEdge': '12',
  'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX', 'elk.layered.mergeEdges': 'false', 'elk.portAlignment.default': 'CENTER',
};
const INTERACTIVE: Record<string, string> = {
  'elk.layered.cycleBreaking.strategy': 'INTERACTIVE', 'elk.layered.layering.strategy': 'INTERACTIVE',
  'elk.layered.crossingMinimization.strategy': 'INTERACTIVE', 'elk.layered.nodePlacement.strategy': 'INTERACTIVE',
};

export function buildFocusGraph(doc: SchemaDocument, nb: Neighborhood, opts: { folded: Set<string>; previous?: Map<string, { x: number; y: number }>; includeViews?: boolean }): { graph: ElkNode; meta: FocusMeta } {
  const tables = new Map(doc.catalog.tables.map((t) => [t.id, t]));
  const columnsByTable = new Map<string, Column[]>();
  for (const c of doc.catalog.columns) columnsByTable.set(c.table, [...(columnsByTable.get(c.table) ?? []), c]);
  const present = new Set(nb.tables.filter((id) => tables.has(id)));
  const meta: FocusMeta = { tables: new Map(), edges: new Map() };
  const ports = new Map<string, ElkPort[]>();
  const children: ElkNode[] = [];
  for (const id of present) {
    const t = tables.get(id)!; const cols = columnsByTable.get(id) ?? [];
    const size = tableSize(t, cols, { folded: opts.folded.has(id) });
    const rowIndex = new Map(size.shownColumns.map((c, i) => [c.name, i]));
    meta.tables.set(id, { ...size, rowIndex });
    ports.set(id, []);
    const prev = opts.previous?.get(id);
    children.push({ id, width: size.width, height: size.height, ...(prev ? { x: prev.x, y: prev.y } : {}), layoutOptions: { 'elk.portConstraints': 'FIXED_POS' }, ports: ports.get(id) });
  }
  // Port on a column row; folded columns anchor on the fold row (last row); missing columns anchor on the header.
  const portFor = (table: string, column: string | undefined, side: 'in' | 'out'): string => {
    const tm = meta.tables.get(table)!; const list = ports.get(table)!;
    const idx = column !== undefined ? tm.rowIndex.get(column) : undefined;
    const y = idx !== undefined ? rowCenterY(idx) : tm.foldedCount && column !== undefined ? rowCenterY(tm.shownColumns.length) : 17;
    const id = `${table}|${column ?? '_'}|${side}`;
    if (!list.some((p) => p.id === id)) list.push({ id, x: side === 'in' ? 0 : tm.width, y, width: 0, height: 0 });
    return id;
  };
  const edges: ElkExtendedEdge[] = [];
  for (const r of nb.relationships) {
    if (!present.has(r.from) || !present.has(r.to)) continue;
    const em: EdgeMeta = { kind: 'fk', from: r.from, to: r.to, fromColumn: r.fromColumns[0], toColumn: r.toColumns[0], rel: r, selfLoop: r.from === r.to };
    meta.edges.set(r.id, em);
    if (em.selfLoop) continue;
    edges.push({ id: r.id, sources: [portFor(r.to, r.toColumns[0], 'out')], targets: [portFor(r.from, r.fromColumns[0], 'in')] });
  }
  for (const j of nb.junctionEdges) {
    if (!present.has(j.left) || !present.has(j.right)) continue;
    const id = `junction:${j.junction}`;
    meta.edges.set(id, { kind: 'junction', from: j.left, to: j.right, selfLoop: false, junction: j.junction });
    edges.push({ id, sources: [portFor(j.left, undefined, 'out')], targets: [portFor(j.right, undefined, 'in')] });
  }
  if (opts.includeViews) for (const v of doc.catalog.viewDependencies) {
    if (!present.has(v.view) || !present.has(v.references)) continue;
    const id = `view:${v.view}->${v.references}`;
    meta.edges.set(id, { kind: 'view', from: v.view, to: v.references, selfLoop: false });
    edges.push({ id, sources: [portFor(v.references, undefined, 'out')], targets: [portFor(v.view, undefined, 'in')] });
  }
  for (const t of doc.catalog.tables) {
    if (!present.has(t.id)) continue;
    const parents = [...(t.partitionOf ? [[t.partitionOf, 'partition'] as const] : []), ...t.inherits.map((p) => [p, 'inherit'] as const)];
    for (const [parent, kind] of parents) {
      if (!present.has(parent)) continue;
      const id = `${kind}:${t.id}->${parent}`;
      meta.edges.set(id, { kind, from: t.id, to: parent, selfLoop: false });
      edges.push({ id, sources: [portFor(parent, undefined, 'out')], targets: [portFor(t.id, undefined, 'in')] });
    }
  }
  const layoutOptions = { ...BASE_OPTIONS, ...(opts.previous?.size ? INTERACTIVE : {}) };
  return { graph: { id: 'root', layoutOptions, children, edges }, meta };
}

export function applyFocusLayout(result: ElkNode, meta: FocusMeta): FocusScene {
  const nodes = (result.children ?? []).map((c) => ({ id: c.id, x: c.x ?? 0, y: c.y ?? 0, width: c.width ?? 0, height: c.height ?? 0 }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges: FocusScene['edges'] = [];
  for (const e of result.edges ?? []) {
    const em = meta.edges.get(e.id); if (!em) continue;
    const s = e.sections?.[0];
    const points = s ? [s.startPoint, ...(s.bendPoints ?? []), s.endPoint] : straight(byId.get(em.to)!, byId.get(em.from)!);
    edges.push({ id: e.id, points, meta: em });
  }
  for (const [id, em] of meta.edges) {
    if (!em.selfLoop) continue;
    const n = byId.get(em.from); const tm = meta.tables.get(em.from); if (!n || !tm) continue;
    const yFrom = n.y + (rowCenterYFor(tm, em.fromColumn)); const yTo = n.y + rowCenterYFor(tm, em.toColumn);
    const x = n.x + n.width;
    edges.push({ id, points: [{ x, y: yTo }, { x: x + STUB + 12, y: yTo }, { x: x + STUB + 12, y: yFrom }, { x, y: yFrom }], meta: em });
  }
  const xs = nodes.map((n) => n.x), ys = nodes.map((n) => n.y);
  const x = Math.min(0, ...xs), y = Math.min(0, ...ys);
  const bounds = { x, y, width: Math.max(1, ...nodes.map((n) => n.x + n.width)) - x, height: Math.max(1, ...nodes.map((n) => n.y + n.height)) - y };
  return { nodes, edges, bounds };
}

function rowCenterYFor(tm: TableMeta, column: string | undefined): number {
  const idx = column !== undefined ? tm.rowIndex.get(column) : undefined;
  return idx !== undefined ? rowCenterY(idx) : tm.foldedCount && column !== undefined ? rowCenterY(tm.shownColumns.length) : ROW_H;
}
function straight(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) {
  return [{ x: a.x + a.width, y: a.y + a.height / 2 }, { x: b.x, y: b.y + b.height / 2 }];
}
```

`Neighborhood` must be exported as a type from `@verdant/core` (Plan 1 Task 13 exports it from `query/neighborhood.ts`; add `export type { Neighborhood, NeighborhoodOptions }` to `query/index.ts` if missing).

- [ ] **Step 4: Run, expect PASS. Commit**

```bash
git add apps/explorer && git commit -m "feat(explorer): focus layout request builder with column ports and scene mapping"
```

---

### Task 7: Canvas: pan/zoom, culling and level of detail

**Files:**
- Create: `apps/explorer/app/composables/useCanvas.ts`, `apps/explorer/app/components/Canvas.vue`, `apps/explorer/app/utils/viewport.ts`
- Test: `apps/explorer/test/viewport.test.ts`

**Interfaces:**
- `viewport.ts`: `Transform { x; y; k }`; `zoomAt(t, screenX, screenY, factor, min = 0.05, max = 3): Transform`; `fitBounds(bounds, viewportW, viewportH, padding = 40): Transform`; `visibleWorldRect(t, w, h): { x; y; width; height }`; `intersects(a, b): boolean`; `lod(k): 'full' | 'names' | 'blocks'` (full ≥ 0.4, names ≥ 0.15, else blocks).
- `useCanvas(el: Ref<HTMLElement|null>)` → `{ transform: Ref<Transform>; size: Ref<{w,h}>; fit(bounds); zoomBy(f); isVisible(box): boolean; lod: ComputedRef }`. Wheel: plain wheel pans, Ctrl/Cmd+wheel or pinch zooms around the pointer; drag on empty canvas pans; double-click on empty canvas fits.
- `Canvas.vue`: wraps an `<svg>` with a `<g :transform>` slot; emits `background-click`; exposes `fit`.

- [ ] **Step 1: Tests**

```ts
import { describe, it, expect } from 'vitest';
import { zoomAt, fitBounds, visibleWorldRect, intersects, lod } from '../app/utils/viewport';

describe('viewport', () => {
  it('zoomAt keeps the point under the cursor fixed', () => {
    const t = { x: 10, y: 20, k: 1 };
    const t2 = zoomAt(t, 100, 100, 2);
    // world point under (100,100) before: ((100-10)/1, (100-20)/1) = (90, 80); after it must map back to (100,100)
    expect(90 * t2.k + t2.x).toBeCloseTo(100); expect(80 * t2.k + t2.y).toBeCloseTo(100);
  });
  it('zoomAt clamps', () => { expect(zoomAt({ x: 0, y: 0, k: 2.9 }, 0, 0, 2).k).toBe(3); expect(zoomAt({ x: 0, y: 0, k: 0.06 }, 0, 0, 0.5).k).toBe(0.05); });
  it('fitBounds centres and never exceeds k=1', () => {
    const t = fitBounds({ x: 0, y: 0, width: 200, height: 100 }, 1000, 1000, 0);
    expect(t.k).toBe(1); expect(t.x).toBe(400); expect(t.y).toBe(450);
    expect(fitBounds({ x: 0, y: 0, width: 4000, height: 1000 }, 1000, 500, 0).k).toBe(0.25);
  });
  it('visibleWorldRect and intersects', () => {
    const r = visibleWorldRect({ x: -100, y: -50, k: 2 }, 400, 200);
    expect(r).toEqual({ x: 50, y: 25, width: 200, height: 100 });
    expect(intersects(r, { x: 240, y: 120, width: 20, height: 20 })).toBe(true);
    expect(intersects(r, { x: 260, y: 120, width: 20, height: 20 })).toBe(false);
  });
  it('lod thresholds', () => { expect(lod(0.4)).toBe('full'); expect(lod(0.39)).toBe('names'); expect(lod(0.15)).toBe('names'); expect(lod(0.149)).toBe('blocks'); });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`apps/explorer/app/utils/viewport.ts`:
```ts
export interface Transform { x: number; y: number; k: number }
export interface Rect { x: number; y: number; width: number; height: number }
export const K_MIN = 0.05, K_MAX = 3;
export function zoomAt(t: Transform, sx: number, sy: number, factor: number, min = K_MIN, max = K_MAX): Transform {
  const k = Math.min(max, Math.max(min, t.k * factor)); const r = k / t.k;
  return { k, x: sx - (sx - t.x) * r, y: sy - (sy - t.y) * r };
}
export function fitBounds(b: Rect, w: number, h: number, padding = 40): Transform {
  const k = Math.min(1, (w - 2 * padding) / Math.max(1, b.width), (h - 2 * padding) / Math.max(1, b.height));
  return { k, x: (w - b.width * k) / 2 - b.x * k, y: (h - b.height * k) / 2 - b.y * k };
}
export function visibleWorldRect(t: Transform, w: number, h: number): Rect { return { x: -t.x / t.k, y: -t.y / t.k, width: w / t.k, height: h / t.k }; }
export function intersects(a: Rect, b: Rect): boolean { return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height; }
export type Lod = 'full' | 'names' | 'blocks';
export function lod(k: number): Lod { return k >= 0.4 ? 'full' : k >= 0.15 ? 'names' : 'blocks'; }
```

`apps/explorer/app/composables/useCanvas.ts`:
```ts
import { zoomAt, fitBounds, visibleWorldRect, intersects, lod, type Transform, type Rect } from '~/utils/viewport';

export function useCanvas(el: Ref<HTMLElement | null>) {
  const transform = ref<Transform>({ x: 0, y: 0, k: 1 });
  const size = ref({ w: 1, h: 1 });
  const animating = ref(false);
  let ro: ResizeObserver | null = null;
  onMounted(() => { ro = new ResizeObserver(([e]) => { if (e) size.value = { w: e.contentRect.width, h: e.contentRect.height }; }); if (el.value) ro.observe(el.value); });
  onBeforeUnmount(() => ro?.disconnect());

  function animateTo(target: Transform, ms = 250) {
    const from = { ...transform.value }; const t0 = performance.now(); animating.value = true;
    const step = (now: number) => { const p = Math.min(1, (now - t0) / ms); const e = 1 - Math.pow(1 - p, 3); transform.value = { x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e, k: from.k + (target.k - from.k) * e }; if (p < 1) requestAnimationFrame(step); else animating.value = false; };
    requestAnimationFrame(step);
  }
  function fit(bounds: Rect, animate = true) { const t = fitBounds(bounds, size.value.w, size.value.h); animate ? animateTo(t) : (transform.value = t); }
  function zoomBy(factor: number) { transform.value = zoomAt(transform.value, size.value.w / 2, size.value.h / 2, factor); }
  function onWheel(e: WheelEvent) {
    e.preventDefault();
    const rect = el.value!.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) transform.value = zoomAt(transform.value, e.clientX - rect.left, e.clientY - rect.top, Math.exp(-e.deltaY * 0.01));
    else transform.value = { ...transform.value, x: transform.value.x - e.deltaX, y: transform.value.y - e.deltaY };
  }
  let drag: { sx: number; sy: number; ox: number; oy: number; moved: boolean } | null = null;
  function onPointerDown(e: PointerEvent) { if (e.button !== 0) return; drag = { sx: e.clientX, sy: e.clientY, ox: transform.value.x, oy: transform.value.y, moved: false }; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); }
  function onPointerMove(e: PointerEvent) { if (!drag) return; const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy; if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true; transform.value = { ...transform.value, x: drag.ox + dx, y: drag.oy + dy }; }
  function onPointerUp(): boolean { const moved = drag?.moved ?? false; drag = null; return moved; }
  const visible = computed(() => visibleWorldRect(transform.value, size.value.w, size.value.h));
  const isVisible = (box: Rect) => intersects(visible.value, box);
  const level = computed(() => lod(transform.value.k));
  return { transform, size, fit, zoomBy, onWheel, onPointerDown, onPointerMove, onPointerUp, isVisible, lod: level, animating };
}
```

`apps/explorer/app/components/Canvas.vue`:
```vue
<script setup lang="ts">
import type { Rect } from '~/utils/viewport';
const root = ref<HTMLElement | null>(null);
const canvas = useCanvas(root);
const emit = defineEmits<{ backgroundClick: [] }>();
function up() { if (!canvas.onPointerUp()) emit('backgroundClick'); }
defineExpose({ fit: canvas.fit, zoomBy: canvas.zoomBy, transform: canvas.transform, isVisible: canvas.isVisible, lod: canvas.lod });
provide('canvas', canvas);
const g = computed(() => `translate(${canvas.transform.value.x} ${canvas.transform.value.y}) scale(${canvas.transform.value.k})`);
</script>
<template>
  <div ref="root" class="canvas" @wheel="canvas.onWheel" @pointerdown="canvas.onPointerDown" @pointermove="canvas.onPointerMove" @pointerup="up" @dblclick.self="$emit('backgroundClick')">
    <svg class="canvas-svg" :width="canvas.size.value.w" :height="canvas.size.value.h" role="img" aria-label="Schema diagram">
      <g :transform="g" :data-lod="canvas.lod.value"><slot :lod="canvas.lod.value" :is-visible="canvas.isVisible" /></g>
    </svg>
  </div>
</template>
<style scoped>
.canvas { position: relative; width: 100%; height: 100%; overflow: hidden; touch-action: none; cursor: grab; background: var(--bg); }
.canvas:active { cursor: grabbing; } .canvas-svg { display: block; }
</style>
```

- [ ] **Step 4: Run, expect PASS. Commit**

```bash
git add apps/explorer && git commit -m "feat(explorer): pan/zoom canvas with culling helpers and level of detail"
```

---

### Task 8: Table box and edge components

**Files:**
- Create: `apps/explorer/app/components/TableBox.vue`, `apps/explorer/app/components/EdgePath.vue`, `apps/explorer/app/utils/notation.ts`
- Test: `apps/explorer/test/notation.test.ts`, `apps/explorer/test/TableBox.test.ts`

**Interfaces:**
- `notation.ts`: `endMarks(meta: EdgeMeta): { atFrom: Mark; atTo: Mark }` where `Mark = 'crow' | 'crow-optional' | 'crow-mandatory' | 'bar' | 'bar-optional' | 'none' | 'triangle'`; `markPath(mark: Mark, dir: 'E'|'W'|'N'|'S'): string` returns an SVG path for a glyph drawn at the origin pointing into the node along `dir`; `edgeD(points): string` (polyline path with 6px rounded corners); `segmentDir(a, b): 'E'|'W'|'N'|'S'`.
- `TableBox.vue` props: `table`, `columns` (shown), `foldedCount`, `width`, `height`, `hue`, `lod`, `selected`, `dimmed`, `pkColumns: Set<string>`, `fkColumns: Set<string>`, `indexedColumns: Set<string>`, `auditColumns: Set<string>`, `hubBadge?: number`, `truncated?: number`. Emits `select(tableId)`, `focus(tableId)`, `select-column(tableId, column)`, `toggle-fold(tableId)`, `expand-hub(tableId)`.
- `EdgePath.vue` props: `edge: FocusScene['edges'][number]`, `lod`, `highlighted`, `dimmed`. Emits `hover(edgeId | null)`, `select(edgeId)`.

- [ ] **Step 1: Tests**

`apps/explorer/test/notation.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { endMarks, markPath, edgeD, segmentDir } from '../app/utils/notation';

const rel = (over: Partial<{ fromCardinality: 'one' | 'many'; fromOptional: boolean }>) => ({ kind: 'fk' as const, from: 'a', to: 'b', selfLoop: false, rel: { id: 'r', from: 'a', fromColumns: ['x'], to: 'b', toColumns: ['id'], fromCardinality: 'many' as const, fromOptional: false, audit: false, ...over } });

describe('endMarks', () => {
  it('many-to-one mandatory: crow+bar at the referencing end, bar at the referenced end', () => {
    expect(endMarks(rel({}))).toEqual({ atFrom: 'crow-mandatory', atTo: 'bar' });
  });
  it('optional: crow+circle', () => { expect(endMarks(rel({ fromOptional: true })).atFrom).toBe('crow-optional'); });
  it('one-to-one: bar both ends, optional gets bar+circle', () => {
    expect(endMarks(rel({ fromCardinality: 'one' }))).toEqual({ atFrom: 'bar', atTo: 'bar' });
    expect(endMarks(rel({ fromCardinality: 'one', fromOptional: true })).atFrom).toBe('bar-optional');
  });
  it('junction: crow both ends; view: none; partition/inherit: triangle at parent', () => {
    expect(endMarks({ kind: 'junction', from: 'a', to: 'b', selfLoop: false })).toEqual({ atFrom: 'crow', atTo: 'crow' });
    expect(endMarks({ kind: 'view', from: 'a', to: 'b', selfLoop: false })).toEqual({ atFrom: 'none', atTo: 'none' });
    expect(endMarks({ kind: 'partition', from: 'child', to: 'parent', selfLoop: false })).toEqual({ atFrom: 'none', atTo: 'triangle' });
  });
});
describe('paths', () => {
  it('segmentDir', () => { expect(segmentDir({ x: 0, y: 0 }, { x: 5, y: 0 })).toBe('E'); expect(segmentDir({ x: 0, y: 0 }, { x: 0, y: -5 })).toBe('N'); });
  it('edgeD produces a path starting with M and containing the last point', () => {
    const d = edgeD([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 40 }]);
    expect(d.startsWith('M0 0')).toBe(true); expect(d).toContain('50 40');
  });
  it('markPath returns non-empty paths for every mark and direction', () => {
    for (const m of ['crow', 'crow-optional', 'crow-mandatory', 'bar', 'bar-optional', 'triangle'] as const) for (const d of ['E', 'W', 'N', 'S'] as const) expect(markPath(m, d).length).toBeGreaterThan(5);
    expect(markPath('none', 'E')).toBe('');
  });
});
```

`apps/explorer/test/TableBox.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import TableBox from '../app/components/TableBox.vue';

const table = { id: 'app.users', schema: 'app', name: 'users', kind: 'table' as const, comment: 'People', rowEstimate: 1200, sizeBytes: null, partitionOf: null, partitionBound: null, inherits: [] };
const col = (name: string, type: string, nullable = true) => ({ table: 'app.users', ordinal: 1, name, type, nullable, default: null, identity: null, generated: null, comment: null, sequence: null });
const base = { table, columns: [col('id', 'integer', false), col('email', 'text', false), col('created_by', 'integer')], foldedCount: 0, width: 220, height: 100, hue: 'var(--c0)', selected: false, dimmed: false, pkColumns: new Set(['id']), fkColumns: new Set(['created_by']), indexedColumns: new Set(['email']), auditColumns: new Set(['created_by']) };
const mountSvg = (props: Record<string, unknown>) => mount({ components: { TableBox }, template: '<svg><TableBox v-bind="p" /></svg>', setup: () => ({ p: props }) });

describe('TableBox', () => {
  it('full LOD renders name, every column, type, and glyphs', () => {
    const w = mountSvg({ ...base, lod: 'full' });
    expect(w.text()).toContain('users'); expect(w.text()).toContain('email'); expect(w.text()).toContain('text');
    expect(w.find('[data-glyph="pk"]').exists()).toBe(true); expect(w.find('[data-glyph="fk"]').exists()).toBe(true);
    expect(w.findAll('[data-notnull]').length).toBe(2);
    expect(w.find('[data-column="created_by"]').classes()).toContain('audit');
  });
  it('names LOD renders the header only', () => {
    const w = mountSvg({ ...base, lod: 'names' });
    expect(w.text()).toContain('users'); expect(w.text()).not.toContain('email');
  });
  it('blocks LOD renders no text', () => { expect(mountSvg({ ...base, lod: 'blocks' }).text().trim()).toBe(''); });
  it('fold row and hub badge render and emit', async () => {
    const w = mountSvg({ ...base, lod: 'full', foldedCount: 7, hubBadge: 37 });
    expect(w.text()).toContain('+7 columns'); expect(w.text()).toContain('+37');
    await w.find('[data-fold]').trigger('click'); expect(w.findComponent(TableBox).emitted('toggle-fold')).toBeTruthy();
    await w.find('[data-hub]').trigger('click'); expect(w.findComponent(TableBox).emitted('expand-hub')).toBeTruthy();
  });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement notation**

`apps/explorer/app/utils/notation.ts`:
```ts
import type { EdgeMeta } from './focusLayout';
export type Mark = 'crow' | 'crow-optional' | 'crow-mandatory' | 'bar' | 'bar-optional' | 'none' | 'triangle';
export type Dir = 'E' | 'W' | 'N' | 'S';

export function endMarks(meta: EdgeMeta): { atFrom: Mark; atTo: Mark } {
  switch (meta.kind) {
    case 'fk': {
      const r = meta.rel!;
      const atFrom: Mark = r.fromCardinality === 'many' ? (r.fromOptional ? 'crow-optional' : 'crow-mandatory') : r.fromOptional ? 'bar-optional' : 'bar';
      return { atFrom, atTo: 'bar' };
    }
    case 'junction': return { atFrom: 'crow', atTo: 'crow' };
    case 'view': return { atFrom: 'none', atTo: 'none' };
    case 'partition': case 'inherit': return { atFrom: 'none', atTo: 'triangle' };
  }
}

export function segmentDir(a: { x: number; y: number }, b: { x: number; y: number }): Dir {
  return Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? (b.x >= a.x ? 'E' : 'W') : (b.y >= a.y ? 'S' : 'N');
}

/** Glyph drawn at the node border (origin), with the edge arriving from direction `dir` means the node lies toward `dir`. */
export function markPath(mark: Mark, dir: Dir): string {
  if (mark === 'none') return '';
  // Build in canonical orientation (node to the East: edge comes from the West along -x), then rotate.
  const L = 12, H = 6;
  const parts: string[] = [];
  const crow = `M${-L} 0 L0 ${-H} M${-L} 0 L0 0 M${-L} 0 L0 ${H}`;
  const bar = (x: number) => `M${x} ${-H} L${x} ${H}`;
  const circle = (x: number) => `M${x - 3} 0 a3 3 0 1 0 6 0 a3 3 0 1 0 -6 0`;
  switch (mark) {
    case 'crow': parts.push(crow); break;
    case 'crow-mandatory': parts.push(crow, bar(-L - 4)); break;
    case 'crow-optional': parts.push(crow, circle(-L - 5)); break;
    case 'bar': parts.push(bar(-6)); break;
    case 'bar-optional': parts.push(bar(-6), circle(-L - 2)); break;
    case 'triangle': parts.push(`M0 0 L${-L} ${-H} L${-L} ${H} Z`); break;
  }
  const d = parts.join(' ');
  const rot: Record<Dir, string> = { E: '', W: 'rotate(180)', S: 'rotate(90)', N: 'rotate(-90)' };
  return rot[dir] ? `${d}` : d; // rotation is applied by the caller via transform; path stays canonical
}

export function edgeD(points: Array<{ x: number; y: number }>, radius = 6): string {
  if (points.length < 2) return '';
  let d = `M${points[0]!.x} ${points[0]!.y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i - 1]!, c = points[i]!, n = points[i + 1]!;
    const r = Math.min(radius, Math.hypot(c.x - p.x, c.y - p.y) / 2, Math.hypot(n.x - c.x, n.y - c.y) / 2);
    const inX = c.x - Math.sign(c.x - p.x) * r, inY = c.y - Math.sign(c.y - p.y) * r;
    const outX = c.x + Math.sign(n.x - c.x) * r, outY = c.y + Math.sign(n.y - c.y) * r;
    d += ` L${inX} ${inY} Q${c.x} ${c.y} ${outX} ${outY}`;
  }
  const last = points[points.length - 1]!;
  return `${d} L${last.x} ${last.y}`;
}
export const MARK_ROTATION: Record<Dir, number> = { E: 0, W: 180, S: 90, N: -90 };
```

- [ ] **Step 4: Implement components**

`apps/explorer/app/components/EdgePath.vue`:
```vue
<script setup lang="ts">
import type { FocusScene } from '~/utils/focusLayout';
import { endMarks, edgeD, markPath, segmentDir, MARK_ROTATION, STUB_LEN } from '~/utils/notation';
import type { Lod } from '~/utils/viewport';
const props = defineProps<{ edge: FocusScene['edges'][number]; lod: Lod; highlighted: boolean; dimmed: boolean }>();
defineEmits<{ hover: [id: string | null]; select: [id: string] }>();
const pts = computed(() => props.edge.points);
const d = computed(() => edgeD(pts.value));
const marks = computed(() => endMarks(props.edge.meta));
// ELK edge runs referenced(to) → referencing(from); points[0] touches `to`, last point touches `from`.
const toEnd = computed(() => { const p = pts.value; const a = p[1] ?? p[0]!; return { x: p[0]!.x, y: p[0]!.y, dir: segmentDir(a, p[0]!) }; });
const fromEnd = computed(() => { const p = pts.value; const n = p.length; const a = p[n - 2] ?? p[n - 1]!; return { x: p[n - 1]!.x, y: p[n - 1]!.y, dir: segmentDir(a, p[n - 1]!) }; });
const dashed = computed(() => props.edge.meta.kind === 'view' || (props.edge.meta.rel?.audit ?? false));
</script>
<template>
  <g class="edge" :class="{ highlighted, dimmed, dashed, [edge.meta.kind]: true }" :data-edge="edge.id"
     @pointerenter="$emit('hover', edge.id)" @pointerleave="$emit('hover', null)" @click.stop="$emit('select', edge.id)">
    <path class="hit" :d="d" />
    <path class="line" :d="d" />
    <template v-if="lod === 'full'">
      <path class="mark" :d="markPath(marks.atTo, toEnd.dir)" :transform="`translate(${toEnd.x} ${toEnd.y}) rotate(${MARK_ROTATION[toEnd.dir]})`" />
      <path class="mark" :d="markPath(marks.atFrom, fromEnd.dir)" :transform="`translate(${fromEnd.x} ${fromEnd.y}) rotate(${MARK_ROTATION[fromEnd.dir]})`" />
    </template>
  </g>
</template>
<style scoped>
.edge .hit { fill: none; stroke: transparent; stroke-width: 12; pointer-events: stroke; }
.edge .line { fill: none; stroke: var(--edge); stroke-width: 1.4; vector-effect: non-scaling-stroke; }
.edge .mark { fill: var(--bg); stroke: var(--edge); stroke-width: 1.4; }
.edge.dashed .line { stroke-dasharray: 5 4; }
.edge.view .line { stroke: var(--text-muted); }
.edge.highlighted .line, .edge.highlighted .mark { stroke: var(--accent); stroke-width: 2.2; }
.edge.dimmed .line, .edge.dimmed .mark { stroke: var(--edge-faded); }
</style>
```

(Remove the unused `STUB_LEN` import if the implementer does not add one; keep imports exact.)

`apps/explorer/app/components/TableBox.vue`:
```vue
<script setup lang="ts">
import type { Column, Table } from '@verdant/core';
import { HEADER_H, ROW_H } from '~/utils/geometry';
import type { Lod } from '~/utils/viewport';
const props = defineProps<{ table: Table; columns: Column[]; foldedCount: number; width: number; height: number; hue: string; lod: Lod; selected: boolean; dimmed: boolean;
  pkColumns: Set<string>; fkColumns: Set<string>; indexedColumns: Set<string>; auditColumns: Set<string>; hubBadge?: number; truncated?: number; x?: number; y?: number }>();
const emit = defineEmits<{ select: [id: string]; focus: [id: string]; selectColumn: [id: string, column: string]; toggleFold: [id: string]; expandHub: [id: string] }>();
const kindGlyph = computed(() => ({ view: '◇', materialized_view: '◈', partitioned: '▤', partition: '▣', foreign: '⇄', table: '' })[props.table.kind]);
const typeX = computed(() => props.width - 10);
</script>
<template>
  <g class="table" :class="{ selected, dimmed }" :transform="`translate(${x ?? 0} ${y ?? 0})`" :data-table="table.id"
     @click.stop="emit('select', table.id)" @dblclick.stop="emit('focus', table.id)">
    <rect class="body" :width="width" :height="height" rx="8" />
    <rect class="stripe" :width="width" :height="4" rx="2" :style="{ fill: hue }" />
    <template v-if="lod !== 'blocks'">
      <text class="name" x="10" :y="HEADER_H / 2 + 5"><tspan v-if="kindGlyph" class="kind">{{ kindGlyph }} </tspan>{{ table.name }}</text>
      <text v-if="table.rowEstimate !== null && lod === 'full'" class="rows" :x="typeX" :y="HEADER_H / 2 + 5" text-anchor="end">{{ table.rowEstimate.toLocaleString() }}</text>
    </template>
    <template v-if="lod === 'full'">
      <line class="sep" x1="0" :x2="width" :y1="HEADER_H" :y2="HEADER_H" />
      <g v-for="(c, i) in columns" :key="c.name" class="column" :class="{ audit: auditColumns.has(c.name), pk: pkColumns.has(c.name) }" :data-column="c.name"
         :transform="`translate(0 ${HEADER_H + i * ROW_H})`" @click.stop="emit('selectColumn', table.id, c.name)">
        <rect class="row-hit" :width="width" :height="ROW_H" />
        <text v-if="pkColumns.has(c.name)" class="glyph" data-glyph="pk" x="8" y="15">⚿</text>
        <text v-else-if="fkColumns.has(c.name)" class="glyph" data-glyph="fk" x="8" y="15">⇢</text>
        <text class="colname" x="24" y="15">{{ c.name }}</text>
        <text class="type mono" :x="typeX" y="15" text-anchor="end">{{ c.type }}</text>
        <circle v-if="!c.nullable" class="notnull" data-notnull :cx="width - 4" cy="11" r="1.8" />
        <rect v-if="indexedColumns.has(c.name)" class="idx" x="0" y="4" width="2" :height="ROW_H - 8" />
      </g>
      <g v-if="foldedCount" class="fold" data-fold :transform="`translate(0 ${HEADER_H + columns.length * ROW_H})`" @click.stop="emit('toggleFold', table.id)">
        <rect class="row-hit" :width="width" :height="ROW_H" />
        <text class="colname muted" x="24" y="15">+{{ foldedCount }} columns</text>
      </g>
    </template>
    <g v-if="hubBadge" class="badge" data-hub :transform="`translate(${width - 6} -8)`" @click.stop="emit('expandHub', table.id)">
      <rect x="-30" y="-9" width="40" height="18" rx="9" /><text x="-10" y="4" text-anchor="middle">+{{ hubBadge }}</text>
    </g>
    <g v-if="truncated" class="badge muted" :transform="`translate(${width - 6} ${height + 10})`"><text x="-10" y="4" text-anchor="middle">+{{ truncated }} more</text></g>
  </g>
</template>
<style scoped>
.table { cursor: pointer; }
.body { fill: var(--surface); stroke: var(--border); stroke-width: 1; }
.table.selected .body { stroke: var(--accent); stroke-width: 2; }
.table.dimmed { opacity: 0.35; }
.name { font-weight: 600; font-size: 13px; fill: var(--text); } .kind { fill: var(--text-muted); }
.rows { font-size: 10px; fill: var(--text-muted); font-family: var(--font-mono); }
.sep { stroke: var(--border); }
.row-hit { fill: transparent; } .column:hover .row-hit { fill: var(--accent-soft); }
.colname { font-size: 12px; fill: var(--text); } .type { font-size: 11px; fill: var(--text-muted); }
.glyph { font-size: 11px; fill: var(--text-muted); } .pk .glyph { fill: var(--accent); }
.audit .colname, .audit .type { fill: var(--text-muted); font-style: italic; }
.notnull { fill: var(--text); } .idx { fill: var(--accent); } .muted { fill: var(--text-muted); }
.badge rect { fill: var(--accent); } .badge text { fill: white; font-size: 11px; font-weight: 600; }
</style>
```

- [ ] **Step 5: Run, expect PASS. Commit**

```bash
git add apps/explorer && git commit -m "feat(explorer): table box and crow's-foot edge components"
```

---

### Task 9: Focus view

**Files:**
- Create: `apps/explorer/app/components/FocusView.vue`, `apps/explorer/app/composables/useFocusScene.ts`

**Interfaces:**
- `useFocusScene(doc, state, personal: { hidden: Ref<Set<string>>; unfolded: Ref<Set<string>> })` → `{ scene: Ref<FocusScene | null>; meta: Ref<FocusMeta | null>; nb: ComputedRef<Neighborhood | null>; busy: Ref<boolean>; fallback: Ref<boolean>; layoutMs: Ref<number> }`. Builds the neighbourhood from `@verdant/core`, builds the ELK request, calls the layout client, caches results by view key `${t}|${d}|${audit}|${junction}|${views}|${[...hidden].sort()}|${[...unfolded].sort()}`, passes previous node positions when the focus table is unchanged.
- `FocusView.vue`: renders the scene inside `Canvas`, wires hover highlighting (edge + both tables + both columns), selection, double-click focus, fold toggle, hub expand (focuses the hub at depth 1), fit on scene change. Emits nothing; writes through `useViewState`.

- [ ] **Step 1: Composable**

`apps/explorer/app/composables/useFocusScene.ts`:
```ts
import { neighborhood, type Neighborhood, type SchemaDocument } from '@verdant/core';
import type { ViewState } from '~/utils/viewState';
import { buildFocusGraph, applyFocusLayout, type FocusMeta, type FocusScene } from '~/utils/focusLayout';
import { createLayoutClient, gridLayout, makeLayoutWorker } from '~/utils/layoutClient';

let client: ReturnType<typeof createLayoutClient> | null = null;
export function layoutClient() { return (client ??= createLayoutClient(makeLayoutWorker, gridLayout)); }

export function useFocusScene(doc: Ref<SchemaDocument | null>, state: ComputedRef<ViewState>, personal: { hidden: Ref<Set<string>>; unfolded: Ref<Set<string>> }) {
  const scene = shallowRef<FocusScene | null>(null); const meta = shallowRef<FocusMeta | null>(null);
  const busy = ref(false); const fallback = ref(false); const layoutMs = ref(0);
  const cache = new Map<string, { scene: FocusScene; meta: FocusMeta }>();
  let lastFocus: string | null = null; let seq = 0;
  const nb = computed<Neighborhood | null>(() => {
    const d = doc.value; const s = state.value;
    if (!d || s.view !== 'focus' || !s.t) return null;
    return neighborhood(d, s.t, { depth: s.d, cap: 40, hidden: personal.hidden.value, includeAudit: s.audit, collapseJunctions: s.junction });
  });
  const key = computed(() => { const s = state.value; return `${s.t}|${s.d}|${s.audit}|${s.junction}|${s.views}|${[...personal.hidden.value].sort()}|${[...personal.unfolded.value].sort()}`; });
  watch([nb, key], async () => {
    const d = doc.value; const n = nb.value; if (!d || !n) { scene.value = null; return; }
    const hit = cache.get(key.value); if (hit) { scene.value = hit.scene; meta.value = hit.meta; return; }
    const folded = new Set(n.tables.filter((t) => !personal.unfolded.value.has(t)));
    const previous = lastFocus === state.value.t && scene.value ? new Map(scene.value.nodes.map((x) => [x.id, { x: x.x, y: x.y }])) : undefined;
    const { graph, meta: m } = buildFocusGraph(d, n, { folded, ...(previous ? { previous } : {}), includeViews: state.value.views });
    const my = ++seq; busy.value = true;
    const result = await layoutClient().layout({ id: key.value, graph });
    if (my !== seq) return; // superseded
    const sc = applyFocusLayout(result.graph, m);
    cache.set(key.value, { scene: sc, meta: m });
    scene.value = sc; meta.value = m; fallback.value = result.fallback; layoutMs.value = result.ms; busy.value = false; lastFocus = state.value.t;
  }, { immediate: true });
  return { scene, meta, nb, busy, fallback, layoutMs };
}
```

- [ ] **Step 2: Component**

`apps/explorer/app/components/FocusView.vue`:
```vue
<script setup lang="ts">
import type { SchemaDocument } from '@verdant/core';
import { clusterHue } from '~/utils/palette';
import { HEADER_H } from '~/utils/geometry';
const props = defineProps<{ doc: SchemaDocument; hidden: Set<string>; unfolded: Set<string> }>();
const emit = defineEmits<{ toggleFold: [id: string] }>();
const { state, update, focus } = useViewState();
const hiddenRef = toRef(props, 'hidden'); const unfoldedRef = toRef(props, 'unfolded');
const { scene, meta, nb, busy, fallback } = useFocusScene(toRef(props, 'doc'), state, { hidden: hiddenRef, unfolded: unfoldedRef });
const canvas = ref<{ fit: (b: { x: number; y: number; width: number; height: number }) => void } | null>(null);
watch(scene, (s) => { if (s) nextTick(() => canvas.value?.fit(s.bounds)); });

const hover = ref<string | null>(null);
const byTable = computed(() => {
  const d = props.doc; const pk = new Map<string, Set<string>>(), fk = new Map<string, Set<string>>(), idx = new Map<string, Set<string>>(), audit = new Map<string, Set<string>>();
  const add = (m: Map<string, Set<string>>, t: string, c: string) => m.set(t, (m.get(t) ?? new Set()).add(c));
  for (const k of d.catalog.constraints) { if (k.kind === 'primary') k.columns.forEach((c) => add(pk, k.table, c)); if (k.kind === 'foreign') k.columns.forEach((c) => add(fk, k.table, c)); }
  for (const i of d.catalog.indexes) if (i.columns[0]) add(idx, i.table, i.columns[0]);
  for (const r of d.analysis.relationships) if (r.audit) r.fromColumns.forEach((c) => add(audit, r.from, c));
  return { pk, fk, idx, audit };
});
const hubs = computed(() => new Map(props.doc.analysis.hubs.map((h) => [h.table, h.inbound])));
const tables = computed(() => new Map(props.doc.catalog.tables.map((t) => [t.id, t])));
const clusterIds = computed(() => props.doc.analysis.clusters.map((c) => c.id));
const empty = new Set<string>();

const highlightedEdges = computed(() => { const s = scene.value; if (!s || !hover.value) return new Set<string>(); return new Set(s.edges.filter((e) => e.id === hover.value || e.meta.from === hover.value || e.meta.to === hover.value).map((e) => e.id)); });
const highlightedTables = computed(() => { const s = scene.value; if (!s || !hover.value) return new Set<string>(); const out = new Set<string>([hover.value]); for (const e of s.edges) if (highlightedEdges.value.has(e.id)) { out.add(e.meta.from); out.add(e.meta.to); } return out; });
const anyHover = computed(() => hover.value !== null);
// Hub badge: inbound references not drawn in this view
function hubBadge(id: string): number | undefined { const total = hubs.value.get(id); if (!total) return undefined; const drawn = scene.value?.edges.filter((e) => e.meta.to === id && e.meta.kind === 'fk').length ?? 0; const rest = total - drawn; return rest > 0 ? rest : undefined; }
function onExpandHub(id: string) { update({ view: 'focus', t: id, d: 1, sel: id }); }
</script>
<template>
  <Canvas ref="canvas" @background-click="update({ sel: null })">
    <template #default="{ lod, isVisible }">
      <g v-if="scene && meta" class="focus-scene" :class="{ busy }">
        <EdgePath v-for="e in scene.edges" :key="e.id" :edge="e" :lod="lod" :highlighted="highlightedEdges.has(e.id)" :dimmed="anyHover && !highlightedEdges.has(e.id)"
                  @hover="hover = $event" @select="update({ sel: $event })" />
        <template v-for="n in scene.nodes" :key="n.id">
          <TableBox v-if="isVisible(n)" :table="tables.get(n.id)!" :columns="meta.tables.get(n.id)!.shownColumns" :folded-count="meta.tables.get(n.id)!.foldedCount"
            :x="n.x" :y="n.y" :width="n.width" :height="n.height" :hue="clusterHue(doc.analysis.tableCluster[n.id] ?? '', clusterIds)" :lod="lod"
            :selected="state.sel === n.id" :dimmed="anyHover && !highlightedTables.has(n.id)"
            :pk-columns="byTable.pk.get(n.id) ?? empty" :fk-columns="byTable.fk.get(n.id) ?? empty" :indexed-columns="byTable.idx.get(n.id) ?? empty" :audit-columns="byTable.audit.get(n.id) ?? empty"
            :hub-badge="hubBadge(n.id)" :truncated="nb?.truncated[n.id]"
            @select="update({ sel: $event })" @focus="focus($event)" @select-column="(t, c) => update({ sel: `${t}.${c}` })" @toggle-fold="emit('toggleFold', $event)" @expand-hub="onExpandHub"
            @pointerenter="hover = n.id" @pointerleave="hover = null" />
        </template>
      </g>
      <text v-if="fallback" class="notice" x="12" y="20">Layout worker unavailable: showing grid layout</text>
    </template>
  </Canvas>
</template>
<style scoped>
.focus-scene.busy { opacity: 0.6; transition: opacity 120ms; }
.notice { font-size: 12px; fill: var(--text-muted); }
</style>
```

`TableBox` emits named in kebab-case in the template (`@select-column`, `@toggle-fold`, `@expand-hub`) map to the camelCase `defineEmits` keys; Vue normalizes both.

- [ ] **Step 3: Wire into the page**

Update `index.vue` to render `<FocusView v-if="state.view === 'focus'" :doc="doc" :hidden="hidden" :unfolded="unfolded" @toggle-fold="toggleFold" />` with `hidden`/`unfolded` as `ref(new Set())` placeholders (replaced by localStorage state in Plan 2b), and a temporary `<ul>` of table links calling `focus(id)` so the view is reachable before the map exists.

- [ ] **Step 4: Manual check against fixtures**

Run: `cp packages/core/fixtures/pagila.json apps/explorer/public/schema.json && pnpm --filter @verdant/explorer dev`, open `/?view=focus&t=public.film&d=1`. Confirm: film in the middle, referenced tables (language) left, referencing tables (film_actor, film_category, inventory) right; edges land on column rows; crow's feet at referencing ends; hover dims unrelated tables; `d=2` adds a ring; `junction=1` collapses film_actor into a many-to-many edge between film and actor. Then `cp packages/core/fixtures/synthetic-500.json apps/explorer/public/schema.json` and open `/?view=focus&t=core.users&d=1`: the hub badge shows the undrawn inbound count and the layout completes; note `layoutMs` from the console.

- [ ] **Step 5: Commit**

```bash
git add apps/explorer && git commit -m "feat(explorer): focus view with worker layout, hover highlighting and hub badges"
```

---

### Task 10: Map view

**Files:**
- Create: `apps/explorer/app/utils/mapLayout.ts`, `apps/explorer/app/components/MapView.vue`, `apps/explorer/app/components/ClusterTile.vue`
- Test: `apps/explorer/test/mapLayout.test.ts`

**Interfaces:**
- `mapLayout.ts`: `TILE_W = 150`, `TILE_H = 26`, `TILE_GAP = 6`, `CLUSTER_PAD = 16`, `CLUSTER_HEADER = 30`; `buildMapGraph(doc): { graph: ElkNode; tiles: Map<clusterId, Array<{ id: string; x: number; y: number }>> /* tile offsets inside the cluster */ }` using `elk.algorithm: 'org.eclipse.elk.stress'`, `elk.stress.desiredEdgeLength: 320`, cluster node size from the tile grid; `applyMapLayout(result, tiles, doc): MapScene` where `MapScene = { clusters: Array<{ id; name; schema; x; y; width; height; tiles: Array<{ id; name; x; y; importance }> }>; ribbons: Array<{ from; to; count; auditCount; x1; y1; x2; y2 }>; bounds }`. Ribbon endpoints are the cluster centres clipped to the cluster rectangles.
- `MapView.vue`: renders clusters and tiles inside `Canvas`; click a tile focuses it; click a cluster header frames it (`c=` in the URL and `fit` to its rect); LOD: tiles show names at `full` and `names`, blocks at `blocks`.

- [ ] **Step 1: Tests**

```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument } from '@verdant/core';
import { buildMapGraph, applyMapLayout, TILE_W, TILE_H } from '../app/utils/mapLayout';
import { gridLayout } from '../app/utils/layoutClient';

const doc = parseDocument(JSON.parse(readFileSync(new URL('../../../packages/core/fixtures/synthetic-500.json', import.meta.url), 'utf8')));

describe('mapLayout', () => {
  it('one ELK node per cluster, one edge per cluster edge, tiles ordered by importance', () => {
    const { graph, tiles } = buildMapGraph(doc);
    expect(graph.children!.length).toBe(doc.analysis.clusters.length);
    expect(graph.edges!.length).toBe(doc.analysis.clusterEdges.length);
    const first = doc.analysis.clusters[0]!; const t = tiles.get(first.id)!;
    expect(t.length).toBe(first.tables.length);
    for (let i = 1; i < t.length; i++) expect(doc.analysis.importance[t[i]!.id]!).toBeLessThanOrEqual(doc.analysis.importance[t[i - 1]!.id]!);
  });
  it('tiles never overlap inside a cluster and fit the cluster box', () => {
    const { graph, tiles } = buildMapGraph(doc);
    for (const c of graph.children!) {
      const t = tiles.get(c.id)!;
      for (const a of t) { expect(a.x + TILE_W).toBeLessThanOrEqual(c.width!); expect(a.y + TILE_H).toBeLessThanOrEqual(c.height!); }
      for (let i = 0; i < t.length; i++) for (let j = i + 1; j < t.length; j++) { const a = t[i]!, b = t[j]!; expect(a.x + TILE_W <= b.x || b.x + TILE_W <= a.x || a.y + TILE_H <= b.y || b.y + TILE_H <= a.y).toBe(true); }
    }
  });
  it('applyMapLayout produces absolute tiles and ribbons', () => {
    const { graph, tiles } = buildMapGraph(doc);
    const scene = applyMapLayout(gridLayout(graph), tiles, doc);
    expect(scene.clusters.flatMap((c) => c.tiles).length).toBe(doc.catalog.tables.length);
    expect(scene.ribbons.length).toBe(doc.analysis.clusterEdges.length);
    expect(scene.bounds.width).toBeGreaterThan(0);
  });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`apps/explorer/app/utils/mapLayout.ts`:
```ts
import type { SchemaDocument } from '@verdant/core';
import type { ElkNode } from './layoutTypes';
export const TILE_W = 150, TILE_H = 26, TILE_GAP = 6, CLUSTER_PAD = 16, CLUSTER_HEADER = 30;
export interface MapScene { clusters: Array<{ id: string; name: string; schema: string; x: number; y: number; width: number; height: number; tiles: Array<{ id: string; name: string; x: number; y: number; importance: number }> }>; ribbons: Array<{ from: string; to: string; count: number; auditCount: number; x1: number; y1: number; x2: number; y2: number }>; bounds: { x: number; y: number; width: number; height: number } }

export function buildMapGraph(doc: SchemaDocument): { graph: ElkNode; tiles: Map<string, Array<{ id: string; x: number; y: number }>> } {
  const tiles = new Map<string, Array<{ id: string; x: number; y: number }>>();
  const children: ElkNode[] = [];
  for (const c of doc.analysis.clusters) {
    const ordered = [...c.tables].sort((a, b) => (doc.analysis.importance[b] ?? 0) - (doc.analysis.importance[a] ?? 0) || a.localeCompare(b));
    const cols = Math.max(1, Math.ceil(Math.sqrt(ordered.length * 0.6)));
    const rows = Math.ceil(ordered.length / cols);
    tiles.set(c.id, ordered.map((id, i) => ({ id, x: CLUSTER_PAD + (i % cols) * (TILE_W + TILE_GAP), y: CLUSTER_HEADER + CLUSTER_PAD + Math.floor(i / cols) * (TILE_H + TILE_GAP) })));
    children.push({ id: c.id, width: CLUSTER_PAD * 2 + cols * (TILE_W + TILE_GAP) - TILE_GAP, height: CLUSTER_HEADER + CLUSTER_PAD * 2 + rows * (TILE_H + TILE_GAP) - TILE_GAP });
  }
  const edges = doc.analysis.clusterEdges.map((e) => ({ id: `${e.from}|${e.to}`, sources: [e.from], targets: [e.to] }));
  return { graph: { id: 'map', layoutOptions: { 'elk.algorithm': 'org.eclipse.elk.stress', 'elk.stress.desiredEdgeLength': '320', 'elk.spacing.nodeNode': '60' }, children, edges }, tiles };
}

function clip(cx: number, cy: number, r: { x: number; y: number; width: number; height: number }, tx: number, ty: number) {
  const dx = tx - cx, dy = ty - cy; if (!dx && !dy) return { x: cx, y: cy };
  const sx = dx ? (r.width / 2) / Math.abs(dx) : Infinity, sy = dy ? (r.height / 2) / Math.abs(dy) : Infinity; const s = Math.min(sx, sy);
  return { x: cx + dx * s, y: cy + dy * s };
}

export function applyMapLayout(result: ElkNode, tiles: Map<string, Array<{ id: string; x: number; y: number }>>, doc: SchemaDocument): MapScene {
  const names = new Map(doc.catalog.tables.map((t) => [t.id, t.name]));
  const byId = new Map(doc.analysis.clusters.map((c) => [c.id, c]));
  const clusters = (result.children ?? []).map((n) => { const c = byId.get(n.id)!; const x = n.x ?? 0, y = n.y ?? 0; return { id: c.id, name: c.name, schema: c.schema, x, y, width: n.width ?? 0, height: n.height ?? 0,
    tiles: (tiles.get(c.id) ?? []).map((t) => ({ id: t.id, name: names.get(t.id) ?? t.id, x: x + t.x, y: y + t.y, importance: doc.analysis.importance[t.id] ?? 0 })) }; });
  const rect = new Map(clusters.map((c) => [c.id, c]));
  const ribbons = doc.analysis.clusterEdges.flatMap((e) => { const a = rect.get(e.from), b = rect.get(e.to); if (!a || !b) return []; const ac = { x: a.x + a.width / 2, y: a.y + a.height / 2 }, bc = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    const p = clip(ac.x, ac.y, a, bc.x, bc.y), q = clip(bc.x, bc.y, b, ac.x, ac.y); return [{ ...e, x1: p.x, y1: p.y, x2: q.x, y2: q.y }]; });
  const x = Math.min(0, ...clusters.map((c) => c.x)), y = Math.min(0, ...clusters.map((c) => c.y));
  return { clusters, ribbons, bounds: { x, y, width: Math.max(1, ...clusters.map((c) => c.x + c.width)) - x, height: Math.max(1, ...clusters.map((c) => c.y + c.height)) - y } };
}
```

`apps/explorer/app/components/ClusterTile.vue`:
```vue
<script setup lang="ts">
import { TILE_W, TILE_H } from '~/utils/mapLayout';
import type { Lod } from '~/utils/viewport';
defineProps<{ tile: { id: string; name: string; x: number; y: number; importance: number }; lod: Lod; hue: string; selected: boolean; hub: boolean; junction: boolean }>();
defineEmits<{ select: [id: string]; focus: [id: string] }>();
</script>
<template>
  <g class="tile" :class="{ selected, hub, junction }" :transform="`translate(${tile.x} ${tile.y})`" :data-table="tile.id" @click.stop="$emit('select', tile.id)" @dblclick.stop="$emit('focus', tile.id)">
    <rect :width="TILE_W" :height="TILE_H" rx="5" />
    <rect class="stripe" width="3" :height="TILE_H" rx="1.5" :style="{ fill: hue }" />
    <text v-if="lod !== 'blocks'" x="10" :y="TILE_H / 2 + 4" :style="{ fontWeight: tile.importance > 3 ? 600 : 400 }">{{ tile.name }}</text>
    <circle v-if="hub" class="hubdot" :cx="TILE_W - 8" :cy="TILE_H / 2" r="3" />
  </g>
</template>
<style scoped>
.tile rect { fill: var(--surface); stroke: var(--border); } .tile { cursor: pointer; }
.tile:hover rect, .tile.selected rect { stroke: var(--accent); }
.tile text { font-size: 11.5px; fill: var(--text); } .tile.junction text { fill: var(--text-muted); font-style: italic; }
.hubdot { fill: var(--accent); }
</style>
```

`apps/explorer/app/components/MapView.vue`:
```vue
<script setup lang="ts">
import type { SchemaDocument } from '@verdant/core';
import { buildMapGraph, applyMapLayout, type MapScene, CLUSTER_HEADER } from '~/utils/mapLayout';
import { clusterHue } from '~/utils/palette';
import { layoutClient } from '~/composables/useFocusScene';
const props = defineProps<{ doc: SchemaDocument }>();
const { state, update, focus } = useViewState();
const scene = shallowRef<MapScene | null>(null);
const canvas = ref<{ fit: (b: { x: number; y: number; width: number; height: number }) => void } | null>(null);
const clusterIds = computed(() => props.doc.analysis.clusters.map((c) => c.id));
const hubs = computed(() => new Set(props.doc.analysis.hubs.map((h) => h.table)));
const junctions = computed(() => new Set(props.doc.analysis.junctions.map((j) => j.table)));
watch(() => props.doc, async (d) => {
  const { graph, tiles } = buildMapGraph(d);
  const r = await layoutClient().layout({ id: `map|${d.catalog.database.fingerprint}`, graph });
  scene.value = applyMapLayout(r.graph, tiles, d);
  await nextTick(); frame();
}, { immediate: true });
watch(() => state.value.c, frame);
function frame() { const s = scene.value; if (!s) return; const c = s.clusters.find((x) => x.id === state.value.c); canvas.value?.fit(c ?? s.bounds); }
const maxCount = computed(() => Math.max(1, ...(scene.value?.ribbons.map((r) => r.count) ?? [1])));
</script>
<template>
  <Canvas ref="canvas" @background-click="update({ sel: null, c: null })">
    <template #default="{ lod, isVisible }">
      <g v-if="scene" class="map">
        <line v-for="r in scene.ribbons" :key="`${r.from}|${r.to}`" class="ribbon" :x1="r.x1" :y1="r.y1" :x2="r.x2" :y2="r.y2" :style="{ strokeWidth: 1 + 6 * (r.count / maxCount) }"><title>{{ r.count }} relationships</title></line>
        <template v-for="c in scene.clusters" :key="c.id">
          <g v-if="isVisible(c)" class="cluster" :class="{ framed: state.c === c.id }" :transform="`translate(${c.x} ${c.y})`" :data-cluster="c.id">
            <rect class="box" :width="c.width" :height="c.height" rx="12" :style="{ stroke: clusterHue(c.id, clusterIds) }" />
            <g class="header" @click.stop="update({ c: c.id, sel: null })"><rect :width="c.width" :height="CLUSTER_HEADER" rx="12" :style="{ fill: clusterHue(c.id, clusterIds) }" /><text x="14" y="20">{{ c.name }} <tspan class="count">· {{ c.tiles.length }}</tspan></text></g>
            <ClusterTile v-for="t in c.tiles" :key="t.id" :tile="{ ...t, x: t.x - c.x, y: t.y - c.y }" :lod="lod" :hue="clusterHue(c.id, clusterIds)" :selected="state.sel === t.id" :hub="hubs.has(t.id)" :junction="junctions.has(t.id)"
                         @select="update({ sel: $event })" @focus="focus($event)" />
          </g>
        </template>
      </g>
    </template>
  </Canvas>
</template>
<style scoped>
.ribbon { stroke: var(--edge-faded); stroke-linecap: round; }
.cluster .box { fill: var(--surface); fill-opacity: 0.6; stroke-width: 1.5; }
.cluster.framed .box { stroke-width: 3; }
.header rect { fill-opacity: 0.18; } .header { cursor: pointer; }
.header text { font-weight: 600; font-size: 13px; fill: var(--text); } .count { font-weight: 400; fill: var(--text-muted); }
</style>
```

Add the stress algorithm check: if ELK rejects `org.eclipse.elk.stress` in the bundled build, use `'elk.algorithm': 'force'` with `'elk.force.repulsion': '4'`; the test does not assert the algorithm name.

- [ ] **Step 4: Wire the page and check**

`index.vue`: render `<MapView v-if="state.view === 'map'" :doc="doc" />` else `FocusView`. Remove the temporary table list.
Run dev with `synthetic-500.json`: the map shows clusters with headers and tiles; zooming out switches tiles to blocks; clicking a header frames the cluster and sets `c=` in the URL; double-clicking a tile opens the focus view; browser back returns to the map.

- [ ] **Step 5: Commit**

```bash
git add apps/explorer && git commit -m "feat(explorer): clustered map view with ribbons and tile LOD"
```

---

## Self-review notes

- Spec §4 modes: Tasks 1–2. §8.1 map layout: Task 10. §8.2 focus layout with ports, hubs, self-loops, seeding: Tasks 6 and 9. §9.3 URL state: Task 3. §10 notation and LOD: Tasks 7–8. §11 worker fallback and invalid document errors: Tasks 1 and 4. §8.3 ELK spike: the synthetic-500 manual check in Task 9 records `layoutMs`; Plan 2b's performance budget test makes it a hard assertion.
- Review Focus 1–5 are pinned to Tasks 6, 6/5, 6, 3, 4.
- Names used across tasks: `useSchemaDocument`, `loadDocument`, `useViewState`, `parseViewState`, `serializeViewState`, `createLayoutClient`, `gridLayout`, `makeLayoutWorker`, `layoutClient()`, `buildFocusGraph`, `applyFocusLayout`, `FocusScene`, `FocusMeta`, `EdgeMeta`, `buildMapGraph`, `applyMapLayout`, `MapScene`, `tableSize`, `rowCenterY`, `clusterHue`, `endMarks`, `markPath`, `edgeD`, `useCanvas`, `Canvas`, `TableBox`, `EdgePath`, `FocusView`, `MapView`, `ClusterTile`. Plan 2b builds on exactly these.
