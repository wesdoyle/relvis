# verdant Agent Context Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give AI agents a cheap, correct, reproducible way to learn a schema from the extracted document (overview, focus, path, search, findings) through a `verdant context` CLI command and a `verdant mcp` stdio server, with every answer budgeted, carrying provenance, and linking to the same explorer view.

**Architecture:** A pure module `packages/core/src/context/` turns a `SchemaDocument` into a `ContextAnswer`: provenance header, typed sections of items, an `omitted` footer, an explorer URL and a token estimate. A generic budget engine truncates a query's draft in a fixed importance order until the text rendering fits. Renderers produce `text`, `md` and `json`. The explorer's search index moves into core so the agent and the palette share one ranking. The CLI adds document discovery, a `context` command with five subcommands and an optional live first read; an `mcp` command wraps the same queries with the official MCP SDK (CLI package only).

**Tech Stack:** TypeScript strict, zod 4, Vitest 5, citty, `fuzzysort` 4 (moves from the explorer to core), `@modelcontextprotocol/sdk` 1.32 (CLI only), Docker `postgres:16-alpine` for the live test.

**Spec:** `docs/superpowers/specs/2026-11-04-verdant-agent-context-design.md` (and the base spec `docs/superpowers/specs/2026-10-15-verdant-design.md`).

## Global Constraints

- The context module is pure: no I/O, no wall clock. "Now" is `ContextOptions.now`, injected; the CLI passes `new Date().toISOString()`.
- Answers are deterministic: every list is sorted (importance descending, then `compareStrings` on id). Never depend on `Map` or object insertion order without sorting.
- Budget: `tokens = Math.ceil(text.length / 4)` on the **text** rendering, whatever the output format. Truncation removes whole items from the end of a section or whole detail blocks; it never cuts inside an item. The provenance line, the first section's header and the omitted footer are never removed. When every truncation step is exhausted the answer is returned as is, with `tokens` above the budget.
- Declared foreign keys (`fk`) and implied relationships (`implied`, name-based, path query only) are never mixed in one list.
- `@verdant/core/browser` must stay free of Node modules after this work (`fuzzysort` is browser-safe; the MCP SDK never enters core).
- The MCP server writes nothing to stdout except protocol frames. Notices go to stderr.
- Credentials never appear in answers, errors or MCP results. Live reads reuse `connectionFromArgs` and `connectionFailure`.
- Tests never connect to a hosted database; the live test uses `usePostgres` from `packages/core/test/helpers/docker-pg.ts`.
- Committed fixtures do not change. Run `pnpm --filter @verdant/core fixtures` at the end and confirm `git status` is clean under `packages/core/fixtures`.
- Commit after every task with a conventional-commit message in plain technical language.

## Review Focus

1. Running the same query twice on `synthetic-500` with the same `now` must give byte-identical text, Markdown and JSON. Pinned in Task 7.
2. Under a budget of 1 (the minimal-form case) no answer may crash, cut inside an item, or drop the provenance line or footer. Pinned in Task 1 and Task 7.
3. `path` between two tables with no declared route must say so and list implied candidates in a separate section; a declared path must never contain an implied hop. Pinned in Task 4.
4. A partition id passed to `focus` or `findings` resolves to its root and the answer says so. Pinned in Task 3 and Task 5.
5. `verdant mcp` must produce no stray stdout: the client test fails on any non-protocol byte. Pinned in Task 10.
6. An unknown table id exits 2 (CLI) or returns a tool error (MCP) that names nearest matches from search. Pinned in Task 8 and Task 10.

---

### Task 1: Answer model, budget engine, provenance and explorer links

**Files:**
- Create: `packages/core/src/context/types.ts`, `packages/core/src/context/provenance.ts`, `packages/core/src/context/links.ts`, `packages/core/src/context/render.ts`, `packages/core/src/context/budget.ts`, `packages/core/src/context/format.ts`
- Test: `packages/core/test/context-budget.test.ts`

**Interfaces (produced):** `ContextAnswer`, `ContextOptions`, `Draft`, `Section`, `Item`, `Omission`, `Provenance`, `ContextError`, `provenance()`, `provenanceLine()`, `explorerLink()`, `renderText()`, `renderMarkdown()`, `renderJson()`, `finalize()`, `fmtCount()`, `fmtBytes()`.

- [ ] **Step 1: Write the failing test**

`packages/core/test/context-budget.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument } from '../src/index.ts';
import { finalize } from '../src/context/budget.ts';
import { provenance, provenanceLine } from '../src/context/provenance.ts';
import { explorerLink } from '../src/context/links.ts';
import { renderText, renderMarkdown } from '../src/context/render.ts';
import type { Draft } from '../src/context/types.ts';

const tiny = parseDocument(JSON.parse(readFileSync(new URL('../fixtures/tiny.json', import.meta.url), 'utf8')));
const NOW = '2026-10-20T00:00:00Z';

function draft(n: number): Draft {
  const items = Array.from({ length: n }, (_, i) => ({ text: `item ${i}`, detail: [`detail ${i}a`, `detail ${i}b`] }));
  return {
    kind: 'overview', args: {}, explorerUrl: '?view=map', fullQuery: 'verdant context overview --budget 9999',
    sections: [{ id: 'a', title: 'Alpha', items: items.slice(0, 2), noun: 'alphas', min: 1 }, { id: 'b', title: 'Beta', items, noun: 'betas' }],
    truncation: [{ section: 'b', drop: 'detail' }, { section: 'b', drop: 'items' }, { section: 'a', drop: 'items' }],
  };
}

describe('provenance', () => {
  it('reads the document header and flags staleness from the injected clock', () => {
    const p = provenance(tiny, NOW);
    expect(p).toMatchObject({ database: 'tiny', source: 'dump', stats: 'none', ageDays: 4, stale: false });
    expect(provenance(tiny, '2026-12-01T00:00:00Z').stale).toBe(true);
    expect(provenanceLine(p)).toBe('tiny · extracted 2026-10-16 (dump) · no usage stats');
  });
});

describe('explorerLink', () => {
  it('is relative by default and absolute to index.html with a site url', () => {
    expect(explorerLink({ view: 'focus', t: 'app.users' })).toBe('?view=focus&t=app.users');
    expect(explorerLink({ view: 'map' }, 'file:///tmp/site/')).toBe('file:///tmp/site/index.html?view=map');
  });
});

describe('finalize (budget engine)', () => {
  it('returns the draft untouched when it fits', () => {
    const a = finalize(draft(3), tiny, { now: NOW, budget: 10_000 });
    expect(a.omitted).toEqual([]);
    expect(a.sections[1]!.items).toHaveLength(3);
    expect(a.tokens).toBe(Math.ceil(renderText(a).length / 4));
  });
  it('drops details first, then items from the end, and records what was omitted', () => {
    const full = finalize(draft(20), tiny, { now: NOW, budget: 10_000 });
    const a = finalize(draft(20), tiny, { now: NOW, budget: Math.floor(full.tokens / 2) });
    expect(a.tokens).toBeLessThanOrEqual(Math.floor(full.tokens / 2));
    expect(a.sections[1]!.items.every((i) => !i.detail)).toBe(true);
    expect(a.sections[1]!.items.length).toBeLessThan(20);
    expect(a.sections[1]!.items[0]!.text).toBe('item 0');
    expect(a.omitted[0]).toEqual({ what: `${20 - a.sections[1]!.items.length} more betas`, query: 'verdant context overview --budget 9999' });
  });
  it('never drops below a section minimum, never cuts an item, and keeps header and footer at budget 1', () => {
    const a = finalize(draft(20), tiny, { now: NOW, budget: 1 });
    expect(a.sections[0]!.items).toHaveLength(1);
    expect(a.sections[1]!.items).toHaveLength(0);
    const text = renderText(a);
    expect(text.startsWith('tiny · extracted 2026-10-16 (dump) · no usage stats')).toBe(true);
    expect(text).toContain('Alpha');
    expect(text).toContain('Omitted:');
    expect(text.trim().endsWith('Explorer: ?view=map')).toBe(true);
    expect(a.tokens).toBeGreaterThan(1);
  });
  it('is deterministic', () => {
    const a = renderMarkdown(finalize(draft(20), tiny, { now: NOW, budget: 120 }));
    const b = renderMarkdown(finalize(draft(20), tiny, { now: NOW, budget: 120 }));
    expect(a).toBe(b);
  });
  it('adds a stale warning line under the provenance line', () => {
    expect(renderText(finalize(draft(1), tiny, { now: '2026-12-01T00:00:00Z', budget: 1000 }))).toMatch(/^tiny · .*\nwarning: this document is 46 days old/);
  });
});
```

- [ ] **Step 2: Run it and confirm it fails with missing modules**

Run: `pnpm --filter @verdant/core exec vitest run test/context-budget.test.ts`
Expected: FAIL, cannot find `../src/context/budget.ts`.

- [ ] **Step 3: Write the model and helpers**

`packages/core/src/context/types.ts`:
```ts
export type QueryKind = 'overview' | 'focus' | 'path' | 'search' | 'findings';
export type OutputFormat = 'text' | 'md' | 'json';

export interface Provenance {
  database: string; extractedAt: string; source: 'live' | 'dump';
  /** read: stats present and no stats query was denied; partial: present with a denied part; none: no stats block. */
  stats: 'read' | 'partial' | 'none';
  fingerprint: string | null; stale: boolean; ageDays: number;
}
export interface Item { text: string; detail?: string[]; data?: Record<string, unknown> }
export interface Section {
  id: string; title: string; items: Item[];
  /** Plural noun for the omitted footer ("clusters"). */
  noun: string;
  /** Fewest items kept under truncation (default 0). */
  min?: number;
}
export interface Omission { what: string; query: string }
export interface TruncationStep { section: string; drop: 'detail' | 'items' }
/** What a query produces before the budget is applied. Items in every section are in importance order, most important first. */
export interface Draft {
  kind: QueryKind; args: Record<string, unknown>; sections: Section[]; explorerUrl: string;
  /** The command that returns the full answer, printed in the omitted footer. */
  fullQuery: string;
  truncation: TruncationStep[];
  /** Query-specific structured data, carried into the JSON answer untouched. */
  data?: unknown;
}
export interface ContextAnswer {
  provenance: Provenance; query: { kind: QueryKind; args: Record<string, unknown> };
  sections: Section[]; omitted: Omission[]; explorerUrl: string; tokens: number; data?: unknown;
}
export interface ContextOptions {
  budget?: number;
  /** ISO instant used for staleness; injected so answers are reproducible. */
  now?: string;
  staleDays?: number;
  /** Absolute site URL (ending in /) the explorer link is made absolute to; relative when absent. */
  siteUrl?: string | null;
}
export class ContextError extends Error {
  constructor(message: string, public code: 'unknown-table' | 'unknown-subject' | 'bad-argument', public nearest: string[] = []) { super(message); }
}
```

`packages/core/src/context/provenance.ts`:
```ts
import type { SchemaDocument } from '../model/types.ts';
import { daysBetween } from '../findings/window.ts';
import type { Provenance } from './types.ts';

export const DEFAULT_STALE_DAYS = 7;

export function provenance(doc: SchemaDocument, now: string, staleDays = DEFAULT_STALE_DAYS): Provenance {
  const db = doc.catalog.database;
  const denied = doc.catalog.extraction.warnings.some((w) => w.code === 'stats_query_denied');
  const ageDays = daysBetween(db.extractedAt, now);
  return { database: db.name, extractedAt: db.extractedAt, source: db.source, stats: doc.stats ? (denied ? 'partial' : 'read') : 'none', fingerprint: db.fingerprint ?? null, stale: ageDays > staleDays, ageDays };
}

export function provenanceLine(p: Provenance): string {
  const stats = p.stats === 'read' ? 'usage stats read' : p.stats === 'partial' ? 'usage stats partly read' : 'no usage stats';
  return `${p.database} · extracted ${p.extractedAt.slice(0, 10)} (${p.source}) · ${stats}`;
}

export function staleLine(p: Provenance): string | null {
  return p.stale ? `warning: this document is ${p.ageDays} days old; re-extract for current structure` : null;
}
```

`packages/core/src/context/links.ts`:
```ts
/**
 * A link to the explorer view that shows the same thing as an answer. The keys are the explorer's URL view state
 * (`view`, `t`, `d`, `path`, `q`, `c`, `lens`); apps/explorer/test/contextLinks.test.ts parses every link produced here.
 * Relative (`?view=…`) unless a site URL is given, then absolute to that site's index.html.
 */
export function explorerLink(params: Record<string, string>, siteUrl?: string | null): string {
  const q = new URLSearchParams(params).toString();
  const base = siteUrl ? `${siteUrl.endsWith('/') ? siteUrl : siteUrl + '/'}index.html` : '';
  return `${base}?${q}`;
}
```

`packages/core/src/context/format.ts`:
```ts
/** 1234 → "1.2k", 1234567 → "1.2M"; null → "?" . */
export function fmtCount(n: number | null | undefined): string {
  if (n === null || n === undefined) return '?';
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}k`;
  if (n < 1e9) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  return `${(n / 1e9).toFixed(1).replace(/\.0$/, '')}G`;
}
/** Bytes in the largest whole unit: 8192 → "8 KB", 1.5 GB → "1.5 GB"; null → "?". */
export function fmtBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '?';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n, u = 0;
  while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
  return `${u === 0 ? v : v.toFixed(1).replace(/\.0$/, '')} ${units[u]}`;
}
```

`packages/core/src/context/render.ts`:
```ts
import { provenanceLine, staleLine } from './provenance.ts';
import type { ContextAnswer } from './types.ts';

function header(a: ContextAnswer): string[] {
  const out = [provenanceLine(a.provenance)];
  const stale = staleLine(a.provenance);
  if (stale) out.push(stale);
  return out;
}
function footer(a: ContextAnswer, md: boolean): string[] {
  const out: string[] = [];
  if (a.omitted.length) out.push(`${md ? '**Omitted:**' : 'Omitted:'} ${a.omitted.map((o) => `${o.what} → ${o.query}`).join('; ')}`);
  out.push(md ? `Explorer: [open this view](${a.explorerUrl})` : `Explorer: ${a.explorerUrl}`);
  return out;
}

export function renderText(a: ContextAnswer): string {
  const out = [...header(a), ''];
  for (const s of a.sections) {
    out.push(s.title);
    for (const i of s.items) { out.push(`- ${i.text}`); for (const d of i.detail ?? []) out.push(`    ${d}`); }
    if (!s.items.length) out.push('- (none)');
    out.push('');
  }
  return [...out, ...footer(a, false), ''].join('\n');
}

export function renderMarkdown(a: ContextAnswer): string {
  const out = [`# ${a.query.kind} — ${a.provenance.database}`, '', ...header(a).map((l) => `_${l}_`), ''];
  for (const s of a.sections) {
    out.push(`## ${s.title}`, '');
    for (const i of s.items) { out.push(`- ${i.text}`); for (const d of i.detail ?? []) out.push(`  - ${d}`); }
    if (!s.items.length) out.push('- (none)');
    out.push('');
  }
  return [...out, ...footer(a, true), ''].join('\n');
}

export const renderJson = (a: ContextAnswer): string => JSON.stringify(a, null, 2) + '\n';

export function render(a: ContextAnswer, format: 'text' | 'md' | 'json'): string {
  return format === 'json' ? renderJson(a) : format === 'md' ? renderMarkdown(a) : renderText(a);
}
```

`packages/core/src/context/budget.ts`:
```ts
import type { SchemaDocument } from '../model/types.ts';
import { provenance } from './provenance.ts';
import { renderText } from './render.ts';
import type { ContextAnswer, ContextOptions, Draft, Item, Section } from './types.ts';

export const tokensOf = (text: string): number => Math.ceil(text.length / 4);

/**
 * Applies the budget to a draft. Truncation follows `draft.truncation` in order: a `detail` step strips detail blocks
 * from the section's items, last item first, each stripped item noting how many lines went; an `items` step removes
 * items from the end down to the section's `min`. After every removal the text rendering is measured again, so an
 * answer is never cut inside an item. Exhausting every step leaves the minimal form with `tokens` above the budget.
 */
export function finalize(draft: Draft, doc: SchemaDocument, o: ContextOptions & { budget: number }): ContextAnswer {
  const sections: Section[] = draft.sections.map((s) => ({ ...s, items: s.items.map((i) => ({ ...i, ...(i.detail ? { detail: [...i.detail] } : {}) })) }));
  const dropped = new Map<string, number>();
  const answer: ContextAnswer = {
    provenance: provenance(doc, o.now ?? '1970-01-01T00:00:00Z', o.staleDays), query: { kind: draft.kind, args: draft.args },
    sections, omitted: [], explorerUrl: draft.explorerUrl, tokens: 0, ...(draft.data !== undefined ? { data: draft.data } : {}),
  };
  const measure = () => { answer.omitted = omissions(sections, dropped, draft.fullQuery); answer.tokens = tokensOf(renderText(answer)); return answer.tokens <= o.budget; };
  if (measure()) return answer;
  for (const step of draft.truncation) {
    const s = sections.find((x) => x.id === step.section);
    if (!s) continue;
    if (step.drop === 'detail') {
      for (let i = s.items.length - 1; i >= 0; i--) {
        const it: Item = s.items[i]!;
        if (!it.detail?.length) continue;
        it.text = `${it.text} (+${it.detail.length} lines omitted)`; delete it.detail;
        if (measure()) return answer;
      }
    } else {
      while (s.items.length > (s.min ?? 0)) {
        s.items.pop(); dropped.set(s.id, (dropped.get(s.id) ?? 0) + 1);
        if (measure()) return answer;
      }
    }
  }
  measure();
  return answer;
}

function omissions(sections: Section[], dropped: Map<string, number>, query: string) {
  return sections.filter((s) => dropped.get(s.id)).map((s) => ({ what: `${dropped.get(s.id)} more ${s.noun}`, query }));
}
```

- [ ] **Step 4: Run the test and make it pass**

Run: `pnpm --filter @verdant/core exec vitest run test/context-budget.test.ts`
Expected: PASS (7 tests). If the "ageDays 4" assertion fails, check `daysBetween` floors whole days from `2026-10-16` to `2026-10-20`.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/context packages/core/test/context-budget.test.ts
git commit -m "feat(core): context answer model, budget engine, provenance and explorer links"
```

---

### Task 2: Overview query

**Files:**
- Create: `packages/core/src/context/overview.ts`, `packages/core/src/context/common.ts`
- Test: `packages/core/test/context-overview.test.ts`

**Interfaces:** `overviewDraft(doc, o)`, `DEFAULT_BUDGETS`, `common.ts` helpers `tableById`, `isView`, `clusterRank`, `hubOf`, `resolveTable`.

- [ ] **Step 1: Write the failing test**

`packages/core/test/context-overview.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument } from '../src/index.ts';
import { overviewDraft } from '../src/context/overview.ts';
import { finalize } from '../src/context/budget.ts';
import { renderText } from '../src/context/render.ts';

const load = (n: string) => parseDocument(JSON.parse(readFileSync(new URL(`../fixtures/${n}.json`, import.meta.url), 'utf8')));
const tiny = load('tiny'); const big = load('synthetic-500');
const NOW = '2026-10-20T00:00:00Z';

describe('overview', () => {
  it('lists schemas, clusters with hub and size, hubs, junctions', () => {
    const d = overviewDraft(tiny, {});
    expect(d.sections.map((s) => s.id)).toEqual(['schemas', 'clusters', 'hubs', 'junctions']);
    expect(d.sections[0]!.items[0]!.text).toBe('app: 6 tables, 1 view');
    expect(d.sections[1]!.items[0]!.text).toMatch(/^app \(schema app\) · hub app\.users · 7 tables/);
    expect(d.sections[3]!.items[0]!.text).toBe('app.memberships: app.users ↔ app.teams');
    expect(d.explorerUrl).toBe('?view=map');
  });
  it('adds a findings summary when the document has findings', () => {
    const d = overviewDraft(big, {});
    const f = d.sections.find((s) => s.id === 'findings')!;
    expect(f.items[0]!.text).toMatch(/^unused-table: \d+ \(high \d+, medium \d+, low \d+\)$/);
  });
  it('ranks clusters by summed importance and shows their strongest edges as detail', () => {
    const d = overviewDraft(big, {});
    const c = d.sections.find((s) => s.id === 'clusters')!;
    expect(c.items[0]!.data!['id']).toBe('core:tenants');
    expect(c.items[0]!.detail![0]).toMatch(/^→ .+: \d+ relationships?$/);
    expect(c.items.length).toBe(56);
  });
  it('fits the default budget on 500 tables and says what it left out', () => {
    const a = finalize(overviewDraft(big, {}), big, { now: NOW, budget: 800 });
    expect(a.tokens).toBeLessThanOrEqual(800);
    expect(a.omitted.some((o) => /more clusters/.test(o.what))).toBe(true);
    expect(renderText(a)).toContain('core.tenants: 316 inbound');
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `pnpm --filter @verdant/core exec vitest run test/context-overview.test.ts`
Expected: FAIL, cannot find `../src/context/overview.ts`.

- [ ] **Step 3: Write the helpers and the query**

`packages/core/src/context/common.ts`:
```ts
import type { Cluster, SchemaDocument, Table } from '../model/types.ts';
import { partitionRoots } from '../model/partitions.ts';
import { compareStrings } from '../util/compare.ts';
import { ContextError } from './types.ts';

export const DEFAULT_BUDGETS = { overview: 800, focus: { 1: 500, 2: 1200, 3: 2500 } as Record<1 | 2 | 3, number>, path: 400, search: 300, findings: 600 } as const;

export const isView = (t: Table) => t.kind === 'view' || t.kind === 'materialized_view';
export const tableById = (doc: SchemaDocument) => new Map(doc.catalog.tables.map((t) => [t.id, t]));
export const byImportance = (doc: SchemaDocument) => (a: string, b: string) => (doc.analysis.importance[b] ?? 0) - (doc.analysis.importance[a] ?? 0) || compareStrings(a, b);

/** Inbound declared relationships per table (self-references excluded). */
export function inbound(doc: SchemaDocument): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of doc.analysis.relationships) if (r.from !== r.to) m.set(r.to, (m.get(r.to) ?? 0) + 1);
  return m;
}

/** The cluster's hub: most inbound relationships, then importance, then id. */
export function hubOf(doc: SchemaDocument, c: Cluster, inb = inbound(doc)): string {
  return [...c.tables].sort((a, b) => (inb.get(b) ?? 0) - (inb.get(a) ?? 0) || byImportance(doc)(a, b))[0] ?? c.id;
}

/** Clusters in importance order: summed member importance, then id. */
export function clusterRank(doc: SchemaDocument): Cluster[] {
  const sum = (c: Cluster) => c.tables.reduce((s, t) => s + (doc.analysis.importance[t] ?? 0), 0);
  return [...doc.analysis.clusters].sort((a, b) => sum(b) - sum(a) || compareStrings(a.id, b.id));
}

/**
 * A table id as the agent typed it, resolved to the id the answer is about. Partitions fold to their root. An unknown
 * id raises ContextError with the nearest matches, which the caller fills from search.
 */
export function resolveTable(doc: SchemaDocument, id: string, nearest: (q: string) => string[]): { id: string; note: string | null } {
  const tables = tableById(doc);
  if (!tables.has(id)) throw new ContextError(`unknown table "${id}"`, 'unknown-table', nearest(id));
  const root = partitionRoots(doc.catalog).get(id);
  return root ? { id: root, note: `${id} is a partition of ${root}; showing the root` } : { id, note: null };
}
```

`packages/core/src/context/overview.ts`:
```ts
import type { SchemaDocument } from '../model/types.ts';
import { partitionRoots } from '../model/partitions.ts';
import { compareStrings } from '../util/compare.ts';
import { FINDING_RULE_ORDER } from '../findings/format.ts';
import { clusterRank, hubOf, inbound, isView, tableById } from './common.ts';
import { fmtBytes, fmtCount } from './format.ts';
import { explorerLink } from './links.ts';
import type { ContextOptions, Draft, Item } from './types.ts';

export function overviewDraft(doc: SchemaDocument, o: ContextOptions): Draft {
  const tables = tableById(doc); const parts = partitionRoots(doc.catalog); const inb = inbound(doc);
  const real = doc.catalog.tables.filter((t) => !parts.has(t.id));
  const schemas: Item[] = [...doc.catalog.schemas].sort((a, b) => compareStrings(a.name, b.name)).map((s) => {
    const mine = real.filter((t) => t.schema === s.name);
    const views = mine.filter(isView).length;
    return { text: `${s.name}: ${mine.length - views} tables, ${views} view${views === 1 ? '' : 's'}`, data: { schema: s.name, tables: mine.length - views, views } };
  });
  const clusters: Item[] = clusterRank(doc).map((c) => {
    const members = c.tables.filter((t) => !parts.has(t)).map((t) => tables.get(t)!).filter(Boolean);
    const rows = members.reduce((s, t) => s + (t.rowEstimate ?? 0), 0); const bytes = members.reduce((s, t) => s + (t.sizeBytes ?? 0), 0);
    const hub = hubOf(doc, c, inb);
    const edges = doc.analysis.clusterEdges.filter((e) => e.from === c.id || e.to === c.id)
      .sort((a, b) => b.count - a.count || compareStrings(a.from + a.to, b.from + b.to)).slice(0, 3)
      .map((e) => `→ ${e.from === c.id ? e.to : e.from}: ${e.count} relationship${e.count === 1 ? '' : 's'}`);
    return { text: `${c.name} (schema ${c.schema}) · hub ${hub} · ${members.length} tables · ~${fmtCount(rows)} rows · ${fmtBytes(bytes)}`, ...(edges.length ? { detail: edges } : {}), data: { id: c.id, hub, tables: members.length, rows, bytes } };
  });
  const hubs: Item[] = [...doc.analysis.hubs].sort((a, b) => b.inbound - a.inbound || compareStrings(a.table, b.table)).map((h) => ({ text: `${h.table}: ${h.inbound} inbound`, data: { table: h.table, inbound: h.inbound } }));
  const junctions: Item[] = [...doc.analysis.junctions].sort((a, b) => compareStrings(a.table, b.table)).map((j) => ({ text: `${j.table}: ${j.left} ↔ ${j.right}`, data: { table: j.table, left: j.left, right: j.right } }));
  const sections = [
    { id: 'schemas', title: `Schemas (${schemas.length})`, items: schemas, noun: 'schemas' },
    { id: 'clusters', title: `Clusters (${clusters.length}, by importance)`, items: clusters, noun: 'clusters' },
    { id: 'hubs', title: `Hubs (${hubs.length})`, items: hubs, noun: 'hubs' },
    { id: 'junctions', title: `Junction tables (${junctions.length})`, items: junctions, noun: 'junction tables' },
  ];
  const cf = doc.analysis.findings.filter((f) => f.category === 'cleanup');
  if (cf.length) {
    const n = (rule: string, sev: string) => cf.filter((f) => f.rule === rule && f.severity === sev).length;
    sections.push({ id: 'findings', title: `Cleanup findings (${cf.length})`, noun: 'rules', items: FINDING_RULE_ORDER.filter((r) => cf.some((f) => f.rule === r)).map((r) => ({ text: `${r}: ${cf.filter((f) => f.rule === r).length} (high ${n(r, 'high')}, medium ${n(r, 'medium')}, low ${n(r, 'low')})`, data: { rule: r } })) });
  }
  return {
    kind: 'overview', args: {}, sections, explorerUrl: explorerLink({ view: 'map' }, o.siteUrl), fullQuery: 'verdant context overview --budget 4000',
    truncation: [{ section: 'clusters', drop: 'detail' }, { section: 'clusters', drop: 'items' }, { section: 'junctions', drop: 'items' }, { section: 'hubs', drop: 'items' }],
  };
}
```

- [ ] **Step 4: Run the test and make it pass**

Run: `pnpm --filter @verdant/core exec vitest run test/context-overview.test.ts`
Expected: PASS (4 tests). If the budget test fails, the fixed sections (schemas, findings summary) plus 5 hubs exceed 800 tokens: lower nothing; instead confirm the clusters section truncates to zero items and the test's omission assertion holds, and report the measured `tokens` in the task summary so the default budget can be revisited in review.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/context packages/core/test/context-overview.test.ts
git commit -m "feat(core): overview context query"
```

---

### Task 3: Focus query

**Files:**
- Create: `packages/core/src/context/focus.ts`
- Modify: `packages/core/src/findings/format.ts` (export `compareFindings`)
- Test: `packages/core/test/context-focus.test.ts`

- [ ] **Step 1: Write the failing test**

`packages/core/test/context-focus.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument } from '../src/index.ts';
import { focusDraft } from '../src/context/focus.ts';
import { finalize } from '../src/context/budget.ts';
import { renderText } from '../src/context/render.ts';
import { ContextError } from '../src/context/types.ts';

const load = (n: string) => parseDocument(JSON.parse(readFileSync(new URL(`../fixtures/${n}.json`, import.meta.url), 'utf8')));
const tiny = load('tiny'); const pagila = load('pagila'); const big = load('synthetic-500');
const NOW = '2026-10-20T00:00:00Z';
const nearest = () => ['app.users'];

describe('focus', () => {
  it('describes the table, columns, keys, indexes and depth-1 neighbourhood', () => {
    const d = focusDraft(tiny, 'app.users', 1, {}, nearest);
    expect(d.sections.map((s) => s.id)).toEqual(['table', 'columns', 'keys', 'indexes', 'neighbourhood']);
    expect(d.sections[0]!.items[0]!.text).toMatch(/^app\.users · table in schema app · cluster app/);
    const cols = d.sections[1]!.items.map((i) => i.text);
    expect(cols[0]).toBe('id integer NOT NULL');
    expect(d.sections[1]!.items[0]!.detail).toEqual([`default nextval('app.users_id_seq'::regclass)`]);
    expect(d.sections[1]!.items[1]!.detail).toEqual(['— Unique login email']);
    expect(d.sections[2]!.items.map((i) => i.text)).toEqual(['primary key (id)', 'unique users_email_key (email)']);
    expect(d.sections[3]!.items.map((i) => i.text)).toEqual(['users_email_key: unique btree (email)']);
    const nb = d.sections[4]!.items;
    expect(nb[0]!.text).toBe('app.teams');
    expect(nb[0]!.detail).toEqual(['teams.owner_id → users.id · many→one · fk', 'teams.created_by → users.id · many→one, optional · fk · audit']);
    expect(nb.map((i) => i.text)).toEqual(['app.teams', 'app.memberships', 'app.tasks', 'app.profiles']);
    expect(d.explorerUrl).toBe('?view=focus&t=app.users');
  });
  it('labels a junction and a view dependency in the neighbourhood', () => {
    const d = focusDraft(tiny, 'app.projects', 2, {}, nearest);
    const nb = d.sections.find((s) => s.id === 'neighbourhood')!.items;
    expect(nb.find((i) => i.text === 'app.open_tasks')!.detail).toEqual(['view reads from app.projects']);
    expect(d.explorerUrl).toBe('?view=focus&t=app.projects&d=2');
  });
  it('folds a partition to its root and says so', () => {
    const d = focusDraft(pagila, 'public.payment_p2022_01', 1, {}, nearest);
    expect(d.sections[0]!.items[0]!.text).toMatch(/^public\.payment /);
    expect(d.sections[0]!.items[0]!.detail).toContain('public.payment_p2022_01 is a partition of public.payment; showing the root');
    expect(d.explorerUrl).toBe('?view=focus&t=public.payment');
  });
  it('includes the table findings with evidence when there are any', () => {
    const d = focusDraft(big, 'analytics.customer_event_28', 1, {}, nearest);
    const f = d.sections.find((s) => s.id === 'findings')!;
    expect(f.items[0]!.text).toMatch(/^unused-table · severity high · confidence high — /);
    expect(f.items[0]!.detail!.length).toBeGreaterThan(0);
  });
  it('fits the default budget on the biggest hub and reports omitted neighbours', () => {
    const a = finalize(focusDraft(big, 'core.tenants', 1, {}, nearest), big, { now: NOW, budget: 500 });
    expect(a.tokens).toBeLessThanOrEqual(500);
    expect(a.omitted.find((o) => /more related tables/.test(o.what))).toBeTruthy();
    expect(renderText(a)).toContain('core.tenants');
  });
  it('rejects an unknown table with nearest matches', () => {
    expect(() => focusDraft(tiny, 'app.user', 1, {}, nearest)).toThrow(ContextError);
    try { focusDraft(tiny, 'app.user', 1, {}, nearest); } catch (e) { expect((e as ContextError).nearest).toEqual(['app.users']); }
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `pnpm --filter @verdant/core exec vitest run test/context-focus.test.ts`
Expected: FAIL, cannot find `../src/context/focus.ts`.

- [ ] **Step 3: Export the findings comparator**

In `packages/core/src/findings/format.ts` rename `byRank` to an exported `compareFindings` (keep the two call sites working):
```ts
export const compareFindings = (a: Finding, b: Finding) => SEV_RANK[a.severity] - SEV_RANK[b.severity] || SEV_RANK[a.confidence] - SEV_RANK[b.confidence] || (a.subject.id < b.subject.id ? -1 : a.subject.id > b.subject.id ? 1 : 0);
```
Replace `.sort(byRank)` with `.sort(compareFindings)` in both formatters, and add `compareFindings` to the `findings/format.ts` export lines in `packages/core/src/index.ts` and `packages/core/src/browser.ts`.

- [ ] **Step 4: Write the query**

`packages/core/src/context/focus.ts`:
```ts
import type { Relationship, SchemaDocument } from '../model/types.ts';
import { neighborhood } from '../query/neighborhood.ts';
import { compareStrings } from '../util/compare.ts';
import { compareFindings } from '../findings/format.ts';
import { byImportance, DEFAULT_BUDGETS, isView, resolveTable, tableById } from './common.ts';
import { fmtBytes, fmtCount } from './format.ts';
import { explorerLink } from './links.ts';
import type { ContextOptions, Draft, Item, Section } from './types.ts';

const short = (id: string) => id.slice(id.indexOf('.') + 1);
/** "teams.owner_id → users.id · many→one, optional · fk · audit", written from `from`'s side. */
function joinLine(r: Relationship): string {
  const card = r.fromCardinality === 'many' ? 'many→one' : 'one→one';
  return `${short(r.from)}.${r.fromColumns.join('+')} → ${short(r.to)}.${r.toColumns.join('+')} · ${card}${r.fromOptional ? ', optional' : ''} · fk${r.audit ? ' · audit' : ''}`;
}

export function focusDraft(doc: SchemaDocument, table: string, depth: 1 | 2 | 3, o: ContextOptions, nearest: (q: string) => string[]): Draft {
  const { id, note } = resolveTable(doc, table, nearest);
  const tables = tableById(doc); const t = tables.get(id)!;
  const cluster = doc.analysis.tableCluster[id] ?? '(none)';
  const head: Item = { text: `${id} · ${t.kind.replace('_', ' ')} in schema ${t.schema} · cluster ${cluster} · ~${fmtCount(t.rowEstimate)} rows · ${fmtBytes(t.sizeBytes)}`, detail: [...(note ? [note] : []), ...(t.comment ? [`— ${t.comment}`] : [])], data: { id, kind: t.kind, schema: t.schema, cluster, rowEstimate: t.rowEstimate, sizeBytes: t.sizeBytes } };
  if (!head.detail!.length) delete head.detail;

  const columns: Item[] = doc.catalog.columns.filter((c) => c.table === id).sort((a, b) => a.ordinal - b.ordinal).map((c) => {
    const detail = [
      ...(c.default !== null ? [`default ${c.default}`] : []),
      ...(c.identity ? [`identity ${c.identity}`] : []), ...(c.generated ? [`generated ${c.generated}`] : []),
      ...(c.comment ? [`— ${c.comment}`] : []),
    ];
    return { text: `${c.name} ${c.type}${c.nullable ? '' : ' NOT NULL'}`, ...(detail.length ? { detail } : {}), data: { name: c.name, type: c.type, nullable: c.nullable } };
  });
  const cons = doc.catalog.constraints.filter((c) => c.table === id && c.kind !== 'foreign');
  const keys: Item[] = [
    ...cons.filter((c) => c.kind === 'primary').map((c) => ({ text: `primary key (${c.columns.join(', ')})`, data: { kind: c.kind, name: c.name } })),
    ...cons.filter((c) => c.kind === 'unique').sort((a, b) => compareStrings(a.name, b.name)).map((c) => ({ text: `unique ${c.name} (${c.columns.join(', ')})`, data: { kind: c.kind, name: c.name } })),
    ...cons.filter((c) => c.kind === 'check' || c.kind === 'exclusion').sort((a, b) => compareStrings(a.name, b.name)).map((c) => ({ text: `${c.kind} ${c.name}: ${c.definition ?? c.columns.join(', ')}`, data: { kind: c.kind, name: c.name } })),
  ];
  const indexes: Item[] = doc.catalog.indexes.filter((i) => i.table === id && !i.primary).sort((a, b) => compareStrings(a.name, b.name))
    .map((i) => ({ text: `${i.name}: ${i.unique ? 'unique ' : ''}${i.method} (${i.expressions ? i.definition.replace(/^.*USING \w+ /, '') : i.columns.join(', ')})${i.predicate ? ` where ${i.predicate}` : ''}`, data: { name: i.name, unique: i.unique, method: i.method } }));

  const n = neighborhood(doc, id, { depth, cap: 10_000, hidden: new Set(), includeAudit: true, collapseJunctions: false, includeViews: true });
  const related = n.tables.filter((x) => x !== id).sort(byImportance(doc));
  const junction = new Map(doc.analysis.junctions.map((j) => [j.table, j]));
  const neighbours: Item[] = related.map((x) => {
    const detail: string[] = [];
    for (const r of n.relationships.filter((r) => (r.from === x && r.to !== x) || (r.to === x && r.from !== x)).sort((a, b) => compareStrings(a.id, b.id))) detail.push(joinLine(r));
    for (const v of doc.catalog.viewDependencies.filter((v) => v.view === x && n.tables.includes(v.references)).sort((a, b) => compareStrings(a.references, b.references))) detail.push(`view reads from ${v.references}`);
    for (const v of doc.catalog.viewDependencies.filter((v) => v.references === x && v.view === id)) detail.push(`read by view ${v.view}`);
    const j = junction.get(x);
    const text = j ? `${x} (junction ${j.left} ↔ ${j.right})` : isView(tables.get(x)!) ? `${x} (view)` : x;
    return { text, ...(detail.length ? { detail } : {}), data: { id: x, cluster: doc.analysis.tableCluster[x] ?? null } };
  });

  const sections: Section[] = [
    { id: 'table', title: id, items: [head], noun: 'lines', min: 1 },
    { id: 'columns', title: `Columns (${columns.length})`, items: columns, noun: 'columns', min: columns.length },
    { id: 'keys', title: 'Keys and constraints', items: keys, noun: 'constraints', min: keys.length },
    { id: 'indexes', title: `Indexes (${indexes.length})`, items: indexes, noun: 'indexes' },
    { id: 'neighbourhood', title: `Related tables within ${depth} hop${depth === 1 ? '' : 's'} (${related.length})`, items: neighbours, noun: 'related tables' },
  ];
  const fs = doc.analysis.findings.filter((f) => f.subject.table === id).sort(compareFindings);
  if (fs.length) sections.push({ id: 'findings', title: `Findings (${fs.length})`, noun: 'findings', items: fs.map((f) => ({ text: `${f.rule} · severity ${f.severity} · confidence ${f.confidence} — ${f.summary}${f.subject.id !== id ? ` (${f.subject.id})` : ''}`, detail: [...f.evidence], data: { id: f.id, rule: f.rule } })) });
  const budget = DEFAULT_BUDGETS.focus[depth];
  return {
    kind: 'focus', args: { table: id, depth }, sections,
    explorerUrl: explorerLink({ view: 'focus', t: id, ...(depth !== 1 ? { d: String(depth) } : {}) }, o.siteUrl),
    fullQuery: `verdant context focus ${id} --depth ${depth} --budget ${budget * 8}`,
    truncation: [{ section: 'findings', drop: 'detail' }, { section: 'neighbourhood', drop: 'detail' }, { section: 'neighbourhood', drop: 'items' }, { section: 'indexes', drop: 'items' }, { section: 'columns', drop: 'detail' }],
  };
}
```

- [ ] **Step 5: Run the test and make it pass**

Run: `pnpm --filter @verdant/core exec vitest run test/context-focus.test.ts test/context-budget.test.ts`
Expected: PASS. If the neighbour order assertion fails, print `tiny.analysis.importance` and confirm the expected order is importance descending (`app.teams` 2.32, `app.memberships` 1.58, `app.tasks` 1.58, `app.profiles` 1.0), ties by id.

- [ ] **Step 6: Commit**

```bash
git add packages/core/src/context packages/core/src/findings/format.ts packages/core/src/index.ts packages/core/src/browser.ts packages/core/test/context-focus.test.ts
git commit -m "feat(core): focus context query with neighbourhood, keys, indexes and findings"
```

---

### Task 4: Path query with implied-relationship fallback

**Files:**
- Create: `packages/core/src/context/path.ts`, `packages/core/src/context/implied.ts`
- Test: `packages/core/test/context-path.test.ts`

- [ ] **Step 1: Write the failing test**

`packages/core/test/context-path.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument, extractDump, buildDocumentFromCatalog } from '../src/index.ts';
import { pathDraft } from '../src/context/path.ts';
import { impliedBetween } from '../src/context/implied.ts';

const tiny = parseDocument(JSON.parse(readFileSync(new URL('../fixtures/tiny.json', import.meta.url), 'utf8')));
const nearest = () => [];

describe('path', () => {
  it('returns the shortest declared join path with oriented hops', () => {
    const d = pathDraft(tiny, 'app.tasks', 'app.teams', {}, nearest);
    const p = d.sections[0]!;
    expect(p.id).toBe('paths');
    expect(p.items[0]!.text).toBe('app.tasks → app.projects → app.teams (2 hops)');
    expect(p.items[0]!.detail).toEqual(['tasks.project_id = projects.id · many→one · fk', 'projects.team_id = teams.id · many→one · fk']);
    expect(d.explorerUrl).toBe('?path=app.tasks%2Capp.teams');
  });
  it('lists equal-length alternatives after the first path, at most three in all', () => {
    const d = pathDraft(tiny, 'app.profiles', 'app.teams', {}, nearest);
    const texts = d.sections[0]!.items.map((i) => i.text);
    expect(texts.length).toBeGreaterThanOrEqual(2);
    expect(texts.length).toBeLessThanOrEqual(3);
    expect(texts[0]).toMatch(/^app\.profiles → app\.users → app\.teams/);
    expect(texts.every((t) => /\(2 hops\)$/.test(t))).toBe(true);
    expect(d.sections[0]!.min).toBe(1);
  });
  it('says when there is no declared path and lists implied candidates separately', async () => {
    const doc = buildDocumentFromCatalog(await extractDump(`
      CREATE TABLE a (id int primary key);
      CREATE TABLE b (id int primary key, a_id int, note text);
    `));
    const d = pathDraft(doc, 'public.b', 'public.a', {}, nearest);
    expect(d.sections[0]!.items[0]!.text).toBe('No path through declared foreign keys between public.b and public.a.');
    expect(d.sections[1]!.id).toBe('implied');
    expect(d.sections[1]!.items[0]!.text).toBe('public.b.a_id ~ public.a.id · implied by column name, no foreign key');
  });
  it('rejects the same table twice', () => {
    expect(() => pathDraft(tiny, 'app.users', 'app.users', {}, nearest)).toThrow(/different/);
  });
});

describe('impliedBetween', () => {
  it('matches <table>_id and <singular>_id without a declared FK, in either direction', async () => {
    const doc = buildDocumentFromCatalog(await extractDump(`
      CREATE TABLE users (id int primary key);
      CREATE TABLE orders (id int primary key, user_id int, users_id int, owner_id int);
      CREATE TABLE lines (id int primary key, order_id int references orders(id));
    `));
    expect(impliedBetween(doc, 'public.orders', 'public.users').map((e) => e.column)).toEqual(['user_id', 'users_id']);
    expect(impliedBetween(doc, 'public.lines', 'public.orders')).toEqual([]);
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `pnpm --filter @verdant/core exec vitest run test/context-path.test.ts`
Expected: FAIL, cannot find `../src/context/path.ts`.

- [ ] **Step 3: Write the implied helper and the query**

`packages/core/src/context/implied.ts`:
```ts
import type { SchemaDocument } from '../model/types.ts';
import { compareStrings } from '../util/compare.ts';

export interface ImpliedEdge { from: string; column: string; to: string; toColumn: string }

const singular = (n: string) => (n.endsWith('ies') ? n.slice(0, -3) + 'y' : n.endsWith('ses') ? n.slice(0, -2) : n.endsWith('s') ? n.slice(0, -1) : n);

/**
 * Columns of `from` that look like references to `to` by name (`<to>_id`, `<singular to>_id`, `<to>_<pk>`) and are
 * not covered by a declared foreign key to `to`. A deliberately small heuristic for the path fallback; the integrity
 * stage will replace it with a proper implied-relationship analysis.
 */
export function impliedBetween(doc: SchemaDocument, from: string, to: string): ImpliedEdge[] {
  const toName = to.slice(to.indexOf('.') + 1);
  const pk = doc.catalog.constraints.find((c) => c.table === to && c.kind === 'primary')?.columns ?? ['id'];
  const toColumn = pk.length === 1 ? pk[0]! : 'id';
  const names = new Set([`${toName}_id`, `${singular(toName)}_id`, `${toName}_${toColumn}`, `${singular(toName)}_${toColumn}`]);
  const declared = new Set(doc.analysis.relationships.filter((r) => r.from === from && r.to === to).flatMap((r) => r.fromColumns));
  return doc.catalog.columns.filter((c) => c.table === from && names.has(c.name) && !declared.has(c.name))
    .sort((a, b) => compareStrings(a.name, b.name)).map((c) => ({ from, column: c.name, to, toColumn }));
}
```

`packages/core/src/context/path.ts`:
```ts
import type { Relationship, SchemaDocument } from '../model/types.ts';
import { shortestPaths } from '../query/paths.ts';
import { DEFAULT_BUDGETS, resolveTable } from './common.ts';
import { impliedBetween } from './implied.ts';
import { explorerLink } from './links.ts';
import { ContextError, type ContextOptions, type Draft, type Item, type Section } from './types.ts';

const short = (id: string) => id.slice(id.indexOf('.') + 1);
/** One hop written in walking order: the side we stand on first. */
function hop(node: string, r: Relationship): { next: string; line: string } {
  const card = r.fromCardinality === 'many' ? 'many→one' : 'one→one';
  if (r.from === node) return { next: r.to, line: `${short(r.from)}.${r.fromColumns.join('+')} = ${short(r.to)}.${r.toColumns.join('+')} · ${card}${r.fromOptional ? ', optional' : ''} · fk${r.audit ? ' · audit' : ''}` };
  return { next: r.from, line: `${short(r.to)}.${r.toColumns.join('+')} = ${short(r.from)}.${r.fromColumns.join('+')} · ${card === 'many→one' ? 'one→many' : 'one→one'} · fk${r.audit ? ' · audit' : ''}` };
}

export function pathDraft(doc: SchemaDocument, fromId: string, toId: string, o: ContextOptions, nearest: (q: string) => string[]): Draft {
  const a = resolveTable(doc, fromId, nearest); const b = resolveTable(doc, toId, nearest);
  if (a.id === b.id) throw new ContextError(`path needs two different tables (both resolve to ${a.id})`, 'bad-argument');
  const notes = [a.note, b.note].filter((n): n is string => !!n);
  const paths = shortestPaths(doc, a.id, b.id, { includeAudit: true, max: 3 });
  const sections: Section[] = [];
  if (paths.length) {
    const items: Item[] = paths.map((p) => {
      const nodes = [a.id]; const lines: string[] = []; let node = a.id;
      for (const r of p) { const h = hop(node, r); lines.push(h.line); node = h.next; nodes.push(node); }
      return { text: `${nodes.join(' → ')} (${p.length} hop${p.length === 1 ? '' : 's'})`, detail: lines, data: { tables: nodes, relationships: p.map((r) => r.id) } };
    });
    sections.push({ id: 'paths', title: `Join paths from ${a.id} to ${b.id} (shortest first)`, items, noun: 'alternative paths', min: 1 });
  } else {
    sections.push({ id: 'paths', title: `Join paths from ${a.id} to ${b.id}`, items: [{ text: `No path through declared foreign keys between ${a.id} and ${b.id}.` }], noun: 'lines', min: 1 });
    const implied = [...impliedBetween(doc, a.id, b.id), ...impliedBetween(doc, b.id, a.id)];
    sections.push({ id: 'implied', title: 'Implied relationships (by column name, not declared; verify before joining)', noun: 'implied relationships',
      items: implied.map((e) => ({ text: `${e.from}.${e.column} ~ ${e.to}.${e.toColumn} · implied by column name, no foreign key`, data: { ...e, kind: 'implied' } })) });
  }
  if (notes.length) sections[0]!.items[0]!.detail = [...notes, ...(sections[0]!.items[0]!.detail ?? [])];
  return {
    kind: 'path', args: { from: a.id, to: b.id }, sections, explorerUrl: explorerLink({ path: `${a.id},${b.id}` }, o.siteUrl),
    fullQuery: `verdant context path ${a.id} ${b.id} --budget ${DEFAULT_BUDGETS.path * 8}`,
    truncation: [{ section: 'paths', drop: 'items' }, { section: 'implied', drop: 'items' }, { section: 'paths', drop: 'detail' }],
  };
}
```

- [ ] **Step 4: Run the test and make it pass**

Run: `pnpm --filter @verdant/core exec vitest run test/context-path.test.ts`
Expected: PASS (5 tests). `shortestPaths` enumerates paths in relationship-id order, so `profiles → users → teams` via `teams_created_by_fk` comes before `teams_owner_fk`; both are 2 hops.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/context packages/core/test/context-path.test.ts
git commit -m "feat(core): path context query with implied-relationship fallback"
```

---

### Task 5: Search moves to core; search and findings queries; `createContext`

**Files:**
- Move: `apps/explorer/app/utils/searchIndex.ts` → `packages/core/src/query/search.ts`; `apps/explorer/test/searchIndex.test.ts` → `packages/core/test/search.test.ts`
- Modify: `packages/core/package.json` (add `"fuzzysort": "^4.0.2"` to dependencies), `apps/explorer/package.json` (remove `fuzzysort`), `packages/core/src/query/index.ts`, `apps/explorer/app/components/Palette.vue:3`, `apps/explorer/app/pages/index.vue:3`, `apps/explorer/nuxt.config.ts` (the `optimizeDeps.include` entry for `fuzzysort` stays; it is still bundled through core)
- Create: `packages/core/src/context/search.ts`, `packages/core/src/context/findingsQuery.ts`, `packages/core/src/context/index.ts`
- Modify: `packages/core/src/index.ts`, `packages/core/src/browser.ts`, `packages/core/test/browser-entry.test.ts`
- Test: `packages/core/test/context-search-findings.test.ts`

- [ ] **Step 1: Move the search index**

```bash
git mv apps/explorer/app/utils/searchIndex.ts packages/core/src/query/search.ts
git mv apps/explorer/test/searchIndex.test.ts packages/core/test/search.test.ts
```
In `packages/core/src/query/search.ts` change the import line to `import { compareStrings } from '../util/compare.ts'; import { partitionRoots } from '../model/partitions.ts'; import type { SchemaDocument } from '../model/types.ts';`.
In `packages/core/test/search.test.ts` change the imports to `import { parseDocument } from '../src/index.ts'; import { buildSearchIndex, search } from '../src/query/search.ts';` and the loader to `const load = (name: string) => parseDocument(JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')));` (drop the `node:path` import).
In `packages/core/src/query/index.ts` add `export { buildSearchIndex, search } from './search.ts'; export type { SearchHit, SearchIndex } from './search.ts';`.
Add `"fuzzysort": "^4.0.2"` to `packages/core/package.json` dependencies and remove it from `apps/explorer/package.json`; run `pnpm install` (the lockfile changes; commit it).
In `Palette.vue` and `index.vue` replace `~/utils/searchIndex` with `@verdant/core/browser`.

- [ ] **Step 2: Run the moved test and the explorer suite**

Run: `pnpm --filter @verdant/core exec vitest run test/search.test.ts test/browser-entry.test.ts && pnpm --filter @verdant/explorer test`
Expected: PASS. The explorer Palette tests still pass because they go through the component.

- [ ] **Step 3: Write the failing test for the two queries and the facade**

`packages/core/test/context-search-findings.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument } from '../src/index.ts';
import { createContext } from '../src/context/index.ts';
import { ContextError } from '../src/context/types.ts';

const load = (n: string) => parseDocument(JSON.parse(readFileSync(new URL(`../fixtures/${n}.json`, import.meta.url), 'utf8')));
const tiny = load('tiny'); const pagila = load('pagila'); const big = load('synthetic-500');
const NOW = '2026-10-20T00:00:00Z';

describe('search', () => {
  it('returns tables and columns with cluster and type', () => {
    const a = createContext(tiny, { now: NOW }).search('email');
    expect(a.sections[0]!.items[0]!.text).toBe('app.users.email · column text in app.users · cluster app');
    expect(a.explorerUrl).toBe('?q=email');
    expect(a.query).toEqual({ kind: 'search', args: { query: 'email' } });
  });
  it('caps at 20 results and names the omission', () => {
    const a = createContext(big, { now: NOW }).search('tenant', { budget: 10_000 });
    expect(a.sections[0]!.items.length).toBeLessThanOrEqual(20);
  });
});

describe('findings', () => {
  it('lists a table findings with evidence, sorted like the panel', () => {
    const a = createContext(big, { now: NOW }).findings('analytics.customer_event_28');
    expect(a.sections[0]!.items[0]!.text).toMatch(/^unused-table analytics\.customer_event_28 · severity high · confidence high — /);
    expect(a.sections[0]!.items[0]!.detail!.length).toBeGreaterThan(0);
    expect(a.explorerUrl).toBe('?view=focus&t=analytics.customer_event_28&lens=cleanup');
  });
  it('groups a cluster by table in importance order', () => {
    const a = createContext(big, { now: NOW }).findings('analytics:customer', { budget: 10_000 });
    const tables = a.sections[0]!.items.map((i) => i.data!['table'] as string);
    const imp = big.analysis.importance;
    for (let i = 1; i < tables.length; i++) expect(imp[tables[i - 1]!]! >= imp[tables[i]!]!).toBe(true);
    expect(a.explorerUrl).toBe('?c=analytics%3Acustomer&lens=cleanup');
  });
  it('folds a partition subject to its root', () => {
    const a = createContext(pagila, { now: NOW }).findings('public.payment_p2022_01');
    expect(a.query.args['subject']).toBe('public.payment');
  });
  it('rejects an unknown subject with nearest matches', () => {
    try { createContext(tiny, { now: NOW }).findings('app.usr'); throw new Error('no throw'); }
    catch (e) { expect(e).toBeInstanceOf(ContextError); expect((e as ContextError).nearest).toContain('app.users'); }
  });
});

describe('createContext', () => {
  it('answers every query from one document and shares the search index', () => {
    const ctx = createContext(tiny, { now: NOW });
    expect(ctx.overview().query.kind).toBe('overview');
    expect(ctx.focus('app.users', 2).query.args).toEqual({ table: 'app.users', depth: 2 });
    expect(ctx.path('app.tasks', 'app.teams').query.kind).toBe('path');
    expect(() => ctx.focus('app.user', 1)).toThrow(ContextError);
  });
});
```

- [ ] **Step 4: Run it and confirm it fails**

Run: `pnpm --filter @verdant/core exec vitest run test/context-search-findings.test.ts`
Expected: FAIL, cannot find `../src/context/index.ts`.

- [ ] **Step 5: Write the queries and the facade**

`packages/core/src/context/search.ts`:
```ts
import type { SchemaDocument } from '../model/types.ts';
import { search, type SearchIndex } from '../query/search.ts';
import { DEFAULT_BUDGETS } from './common.ts';
import { explorerLink } from './links.ts';
import type { ContextOptions, Draft, Item } from './types.ts';

export const SEARCH_LIMIT = 20;

export function searchDraft(doc: SchemaDocument, index: SearchIndex, query: string, o: ContextOptions): Draft {
  const cols = new Map(doc.catalog.columns.map((c) => [`${c.table}.${c.name}`, c]));
  const items: Item[] = search(index, query, SEARCH_LIMIT).map((h) => {
    const cluster = doc.analysis.tableCluster[h.table ?? h.id];
    const where = cluster ? ` · cluster ${cluster}` : '';
    if (h.kind === 'column') { const c = cols.get(h.id)!; return { text: `${h.id} · column ${c.type} in ${h.table}${where}`, data: { kind: 'column', id: h.id, table: h.table, type: c.type } }; }
    if (h.kind === 'type') return { text: `${h.id} · ${h.detail}`, data: { kind: 'type', id: h.id } };
    return { text: `${h.id} · ${h.detail}${where}`, data: { kind: 'table', id: h.id } };
  });
  return {
    kind: 'search', args: { query }, sections: [{ id: 'results', title: `Matches for "${query}" (${items.length}${items.length === SEARCH_LIMIT ? ', first 20' : ''})`, items, noun: 'matches' }],
    explorerUrl: explorerLink({ q: query }, o.siteUrl), fullQuery: `verdant context search ${JSON.stringify(query)} --budget ${DEFAULT_BUDGETS.search * 8}`,
    truncation: [{ section: 'results', drop: 'items' }],
  };
}
```

`packages/core/src/context/findingsQuery.ts`:
```ts
import type { Finding, SchemaDocument } from '../model/types.ts';
import { compareFindings } from '../findings/format.ts';
import { byImportance, DEFAULT_BUDGETS, resolveTable } from './common.ts';
import { explorerLink } from './links.ts';
import { ContextError, type ContextOptions, type Draft, type Item } from './types.ts';

const item = (f: Finding): Item => ({ text: `${f.rule} ${f.subject.id} · severity ${f.severity} · confidence ${f.confidence} — ${f.summary}`, detail: [...f.evidence], data: { id: f.id, rule: f.rule, table: f.subject.table, severity: f.severity, confidence: f.confidence } });

export function findingsDraft(doc: SchemaDocument, subject: string, o: ContextOptions, nearest: (q: string) => string[]): Draft {
  const cluster = doc.analysis.clusters.find((c) => c.id === subject || c.name === subject);
  let id: string; let note: string | null = null; let items: Item[]; let url: string;
  if (cluster) {
    id = cluster.id;
    const members = [...cluster.tables].sort(byImportance(doc));
    items = members.flatMap((t) => doc.analysis.findings.filter((f) => f.subject.table === t).sort(compareFindings).map(item));
    url = explorerLink({ c: cluster.id, lens: 'cleanup' }, o.siteUrl);
  } else {
    let r: ReturnType<typeof resolveTable>;
    try { r = resolveTable(doc, subject, nearest); }
    catch (e) { if (e instanceof ContextError) throw new ContextError(`unknown table or cluster "${subject}"`, 'unknown-subject', e.nearest); throw e; }
    id = r.id; note = r.note;
    items = doc.analysis.findings.filter((f) => f.subject.table === id).sort(compareFindings).map(item);
    url = explorerLink({ view: 'focus', t: id, lens: 'cleanup' }, o.siteUrl);
  }
  if (note && items[0]) items[0].detail = [note, ...(items[0].detail ?? [])];
  return {
    kind: 'findings', args: { subject: id }, explorerUrl: url, fullQuery: `verdant context findings ${id} --budget ${DEFAULT_BUDGETS.findings * 8}`,
    sections: [{ id: 'findings', title: `Findings for ${id} (${items.length})`, items: items.length || !note ? items : [{ text: note }], noun: 'findings' }],
    truncation: [{ section: 'findings', drop: 'detail' }, { section: 'findings', drop: 'items' }],
  };
}
```

`packages/core/src/context/index.ts`:
```ts
import type { SchemaDocument } from '../model/types.ts';
import { buildSearchIndex, search, type SearchIndex } from '../query/search.ts';
import { finalize } from './budget.ts';
import { DEFAULT_BUDGETS } from './common.ts';
import { findingsDraft } from './findingsQuery.ts';
import { focusDraft } from './focus.ts';
import { overviewDraft } from './overview.ts';
import { pathDraft } from './path.ts';
import { searchDraft } from './search.ts';
import type { ContextAnswer, ContextOptions } from './types.ts';

export type { ContextAnswer, ContextOptions, Draft, Item, Omission, OutputFormat, Provenance, QueryKind, Section } from './types.ts';
export { ContextError } from './types.ts';
export { render, renderJson, renderMarkdown, renderText } from './render.ts';
export { provenance, provenanceLine, DEFAULT_STALE_DAYS } from './provenance.ts';
export { explorerLink } from './links.ts';
export { DEFAULT_BUDGETS } from './common.ts';
export { tokensOf } from './budget.ts';

export interface SchemaContext {
  overview(o?: ContextOptions): ContextAnswer;
  focus(table: string, depth?: 1 | 2 | 3, o?: ContextOptions): ContextAnswer;
  path(from: string, to: string, o?: ContextOptions): ContextAnswer;
  search(query: string, o?: ContextOptions): ContextAnswer;
  findings(subject: string, o?: ContextOptions): ContextAnswer;
}

/**
 * The five agent queries over one document. The search index is built once, on first use, and shared, so a long-lived
 * server pays for it once per document load. Options given here are defaults for every call.
 */
export function createContext(doc: SchemaDocument, base: ContextOptions = {}): SchemaContext {
  let index: SearchIndex | null = null;
  const idx = () => (index ??= buildSearchIndex(doc));
  const nearest = (q: string) => search(idx(), q, 5).filter((h) => h.kind === 'table').map((h) => h.id);
  const opts = (o?: ContextOptions, budget?: number) => ({ ...base, ...o, budget: o?.budget ?? base.budget ?? budget! });
  return {
    overview: (o) => { const x = opts(o, DEFAULT_BUDGETS.overview); return finalize(overviewDraft(doc, x), doc, x); },
    focus: (table, depth = 1, o) => { const x = opts(o, DEFAULT_BUDGETS.focus[depth]); return finalize(focusDraft(doc, table, depth, x, nearest), doc, x); },
    path: (from, to, o) => { const x = opts(o, DEFAULT_BUDGETS.path); return finalize(pathDraft(doc, from, to, x, nearest), doc, x); },
    search: (query, o) => { const x = opts(o, DEFAULT_BUDGETS.search); return finalize(searchDraft(doc, idx(), query, x), doc, x); },
    findings: (subject, o) => { const x = opts(o, DEFAULT_BUDGETS.findings); return finalize(findingsDraft(doc, subject, x, nearest), doc, x); },
  };
}
```

Add to both `packages/core/src/index.ts` and `packages/core/src/browser.ts`: `export * from './context/index.ts';`. In `packages/core/test/browser-entry.test.ts` add `'createContext'`, `'renderMarkdown'`, `'buildSearchIndex'` to the exported-name list.

- [ ] **Step 6: Run the tests and make them pass**

Run: `pnpm --filter @verdant/core test`
Expected: PASS, including `browser-entry` (fuzzysort is not on the forbidden list and has no Node imports).

- [ ] **Step 7: Lint, typecheck, commit**

Run: `pnpm lint && pnpm typecheck`
Expected: clean.
```bash
git add -A packages/core apps/explorer/app apps/explorer/test apps/explorer/package.json pnpm-lock.yaml
git commit -m "feat(core): search and findings context queries; createContext facade; search index moves to core"
```

---

### Task 6: Explorer link cross-check

**Files:**
- Test: `apps/explorer/test/contextLinks.test.ts`

- [ ] **Step 1: Write the test**

`apps/explorer/test/contextLinks.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createContext, parseDocument } from '@verdant/core/browser';
import { parseViewState } from '../app/utils/viewState';

const doc = parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/synthetic-500.json'), 'utf8')));
const known = { tables: new Set(doc.catalog.tables.map((t) => t.id)), clusters: new Set(doc.analysis.clusters.map((c) => c.id)) };
const query = (url: string) => Object.fromEntries(new URLSearchParams(url.slice(url.indexOf('?') + 1)));
const ctx = createContext(doc, { now: '2026-10-20T00:00:00Z' });

describe('explorer links from context answers', () => {
  it('overview opens the map', () => { expect(parseViewState(query(ctx.overview().explorerUrl), known).state.view).toBe('map'); });
  it('focus opens the focus view at the same table and depth', () => {
    const { state, notices } = parseViewState(query(ctx.focus('core.tenants', 2).explorerUrl), known);
    expect(notices).toEqual([]); expect(state).toMatchObject({ view: 'focus', t: 'core.tenants', d: 2 });
  });
  it('path sets both endpoints', () => {
    const { state, notices } = parseViewState(query(ctx.path('billing.invoice', 'core.tenants').explorerUrl), known);
    expect(notices).toEqual([]); expect(state.path).toEqual(['billing.invoice', 'core.tenants']);
  });
  it('search sets the palette query and findings turn the cleanup lens on', () => {
    expect(parseViewState(query(ctx.search('tenant').explorerUrl), known).state.q).toBe('tenant');
    expect(parseViewState(query(ctx.findings('core.tenants').explorerUrl), known).state).toMatchObject({ view: 'focus', t: 'core.tenants', lens: 'cleanup' });
    expect(parseViewState(query(ctx.findings('analytics:customer').explorerUrl), known).state).toMatchObject({ c: 'analytics:customer', lens: 'cleanup' });
  });
});
```

- [ ] **Step 2: Run it**

Run: `pnpm --filter @verdant/explorer exec vitest run test/contextLinks.test.ts`
Expected: PASS (4 tests). A failure here means `links.ts` and `viewState.ts` disagree on a key; fix `links.ts`, never the explorer.

- [ ] **Step 3: Commit**

```bash
git add apps/explorer/test/contextLinks.test.ts
git commit -m "test(explorer): context answers link to parseable explorer views"
```

---

### Task 7: Snapshots, determinism and budget tests on the fixtures

**Files:**
- Test: `packages/core/test/context-snapshots.test.ts`, `packages/core/test/__snapshots__/context-snapshots.test.ts.snap` (generated)

- [ ] **Step 1: Write the test**

`packages/core/test/context-snapshots.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument, createContext, renderText, renderMarkdown, renderJson, DEFAULT_BUDGETS, type ContextAnswer } from '../src/index.ts';

const load = (n: string) => parseDocument(JSON.parse(readFileSync(new URL(`../fixtures/${n}.json`, import.meta.url), 'utf8')));
const NOW = '2026-10-20T00:00:00Z';
const fixtures = { tiny: load('tiny'), pagila: load('pagila'), big: load('synthetic-500') };
type Q = (ctx: ReturnType<typeof createContext>) => ContextAnswer;
const queries: Record<string, Record<string, Q>> = {
  tiny: { overview: (c) => c.overview(), 'focus users d2': (c) => c.focus('app.users', 2), 'path tasks teams': (c) => c.path('app.tasks', 'app.teams'), 'search email': (c) => c.search('email'), 'findings users': (c) => c.findings('app.users') },
  pagila: { overview: (c) => c.overview(), 'focus film d1': (c) => c.focus('public.film', 1), 'focus payment partition': (c) => c.focus('public.payment_p2022_01', 1), 'path customer film': (c) => c.path('public.customer', 'public.film'), 'findings public cluster': (c) => c.findings('public') },
};

describe('renderings are pinned', () => {
  for (const [name, qs] of Object.entries(queries)) for (const [label, q] of Object.entries(qs)) {
    it(`${name}: ${label}`, () => {
      const a = q(createContext(fixtures[name as keyof typeof fixtures], { now: NOW }));
      expect(renderText(a)).toMatchSnapshot('text'); expect(renderMarkdown(a)).toMatchSnapshot('md');
    });
  }
});

describe('determinism', () => {
  it('two runs of every query on synthetic-500 are byte-identical in every format', () => {
    const run = () => { const c = createContext(fixtures.big, { now: NOW }); return [c.overview(), c.focus('core.tenants', 2), c.path('billing.invoice', 'core.users'), c.search('note'), c.findings('analytics:customer')].map((a) => renderText(a) + renderMarkdown(a) + renderJson(a)).join('\n'); };
    expect(run()).toBe(run());
  });
});

describe('budgets on synthetic-500', () => {
  const c = createContext(fixtures.big, { now: NOW });
  it('defaults hold', () => {
    expect(c.overview().tokens).toBeLessThanOrEqual(DEFAULT_BUDGETS.overview);
    expect(c.focus('core.tenants', 1).tokens).toBeLessThanOrEqual(DEFAULT_BUDGETS.focus[1]);
    expect(c.focus('billing.invoice', 2).tokens).toBeLessThanOrEqual(DEFAULT_BUDGETS.focus[2]);
    expect(c.path('billing.invoice', 'core.users').tokens).toBeLessThanOrEqual(DEFAULT_BUDGETS.path);
    expect(c.search('note').tokens).toBeLessThanOrEqual(DEFAULT_BUDGETS.search);
    expect(c.findings('analytics:customer').tokens).toBeLessThanOrEqual(DEFAULT_BUDGETS.findings);
  });
  it('a requested budget is honoured at every size down to the minimal form', () => {
    let last = Infinity;
    for (const budget of [3000, 1500, 800, 400, 200, 100, 50, 10, 1]) {
      const a = c.focus('core.tenants', 2, { budget });
      expect(a.tokens).toBeLessThanOrEqual(Math.max(budget, a.tokens));
      if (budget >= 50) expect(a.tokens).toBeLessThanOrEqual(budget);
      expect(a.tokens).toBeLessThanOrEqual(last); last = a.tokens;
      expect(renderText(a)).toMatch(/\nExplorer: \?view=focus&t=core\.tenants&d=2\n$/);
    }
  });
  it('truncation shrinks sections in the declared order', () => {
    const full = c.focus('core.tenants', 1, { budget: 100_000 });
    const mid = c.focus('core.tenants', 1, { budget: Math.floor(full.tokens / 3) });
    const nbFull = full.sections.find((s) => s.id === 'neighbourhood')!; const nbMid = mid.sections.find((s) => s.id === 'neighbourhood')!;
    expect(nbMid.items.length).toBeLessThan(nbFull.items.length);
    expect(mid.sections.find((s) => s.id === 'columns')!.items.length).toBe(full.sections.find((s) => s.id === 'columns')!.items.length);
  });
});
```

- [ ] **Step 2: Run it, review the generated snapshots, run again**

Run: `pnpm --filter @verdant/core exec vitest run test/context-snapshots.test.ts`
Expected: PASS and a new snapshot file. Open the snapshot file and read every rendering once: no `undefined`, no `NaN`, no `[object Object]`, every answer ends with an `Explorer:` line, the partition focus says "showing the root". Then run the same command again: PASS with no snapshot changes. If the "defaults hold" test fails, do not raise `DEFAULT_BUDGETS`; report the measured numbers in the task summary for review.

- [ ] **Step 3: Commit**

```bash
git add packages/core/test/context-snapshots.test.ts packages/core/test/__snapshots__/context-snapshots.test.ts.snap
git commit -m "test(core): pin context renderings, determinism and budgets on the fixtures"
```

---

### Task 8: `verdant context` CLI command and document discovery

**Files:**
- Create: `packages/cli/src/discover.ts`, `packages/cli/src/commands/context.ts`
- Modify: `packages/cli/src/main.ts`
- Test: `packages/cli/test/context.test.ts`

- [ ] **Step 1: Write the failing test**

`packages/cli/test/context.test.ts`:
```ts
import { describe, it, expect, beforeAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/verdant.mjs', import.meta.url));
const tiny = fileURLToPath(new URL('../../core/fixtures/tiny.json', import.meta.url));
const big = fileURLToPath(new URL('../../core/fixtures/synthetic-500.json', import.meta.url));
const baseEnv = () => { const env: Record<string, string> = {}; for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('PG') && k !== 'DATABASE_URL' && k !== 'VERDANT_SCHEMA') env[k] = v; return env; };
const run = (args: string[], o: { cwd?: string; env?: Record<string, string> } = {}) => spawnSync('node', [bin, ...args], { encoding: 'utf8', env: { ...baseEnv(), ...o.env }, cwd: o.cwd ?? process.cwd() });
let dir = '';
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'verdant-ctx-')); });

describe('verdant context', () => {
  it('overview in text, md and json', () => {
    const t = run(['context', 'overview', '--schema', tiny]);
    expect(t.status, t.stderr).toBe(0);
    expect(t.stdout).toMatch(/^tiny · extracted 2026-10-16 \(dump\) · no usage stats\n/);
    expect(t.stdout).toContain('Explorer: ?view=map');
    expect(run(['context', 'overview', '--schema', tiny, '--format', 'md']).stdout).toMatch(/^# overview — tiny\n/);
    const j = JSON.parse(run(['context', 'overview', '--schema', tiny, '--format', 'json']).stdout);
    expect(j.query).toEqual({ kind: 'overview', args: {} }); expect(typeof j.tokens).toBe('number');
  });
  it('focus with depth, path, search, findings', () => {
    expect(run(['context', 'focus', 'app.users', '--schema', tiny, '--depth', '2']).stdout).toContain('Explorer: ?view=focus&t=app.users&d=2');
    expect(run(['context', 'path', 'app.tasks', 'app.teams', '--schema', tiny]).stdout).toContain('app.tasks → app.projects → app.teams (2 hops)');
    expect(run(['context', 'search', 'email', '--schema', tiny]).stdout).toContain('app.users.email');
    expect(run(['context', 'findings', 'analytics:customer', '--schema', big]).stdout).toContain('Findings for analytics:customer');
  });
  it('honours --budget', () => {
    const j = JSON.parse(run(['context', 'overview', '--schema', big, '--format', 'json', '--budget', '300']).stdout);
    expect(j.tokens).toBeLessThanOrEqual(300);
  });
  it('exits 2 for an unknown table and names nearest matches', () => {
    const r = run(['context', 'focus', 'app.user', '--schema', tiny]);
    expect(r.status).toBe(2); expect(r.stderr).toMatch(/unknown table "app\.user".*did you mean: app\.users/s);
    expect(run(['context', 'focus', 'app.users', '--schema', tiny, '--depth', '4']).status).toBe(2);
    expect(run(['context', 'overview', '--schema', tiny, '--format', 'xml']).status).toBe(2);
  });
  it('discovers the document: --schema, then VERDANT_SCHEMA, then ./verdant/schema.json, then ./schema.json', () => {
    const missing = run(['context', 'overview'], { cwd: dir });
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(/no schema document found.*verdant\/schema\.json.*schema\.json.*verdant extract/s);
    copyFileSync(tiny, join(dir, 'schema.json'));
    expect(run(['context', 'overview'], { cwd: dir }).stdout).toMatch(/^tiny ·/);
    mkdirSync(join(dir, 'verdant')); copyFileSync(big, join(dir, 'verdant', 'schema.json'));
    expect(run(['context', 'overview'], { cwd: dir }).stdout).toMatch(/^synthetic ·/);
    const pagila = fileURLToPath(new URL('../../core/fixtures/pagila.json', import.meta.url));
    expect(run(['context', 'overview'], { cwd: dir, env: { VERDANT_SCHEMA: pagila } }).stdout).toMatch(/^pagila ·/);
    expect(run(['context', 'overview', '--schema', tiny], { cwd: dir, env: { VERDANT_SCHEMA: pagila } }).stdout).toMatch(/^tiny ·/);
    const bad = run(['context', 'overview'], { cwd: dir, env: { VERDANT_SCHEMA: join(dir, 'nope.json') } });
    expect(bad.status).toBe(1); expect(bad.stderr).toMatch(/VERDANT_SCHEMA/);
  });
  it('makes the explorer link absolute next to a .verdant-build marker', () => {
    const site = join(dir, 'site'); mkdirSync(site); copyFileSync(tiny, join(site, 'schema.json')); writeFileSync(join(site, '.verdant-build'), '{}');
    expect(run(['context', 'overview', '--schema', join(site, 'schema.json')]).stdout).toMatch(/Explorer: file:\/\/.*\/site\/index\.html\?view=map/);
  });
  it('warns on a stale document', () => {
    expect(run(['context', 'overview', '--schema', tiny]).stdout).toMatch(/warning: this document is \d+ days old/);
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `pnpm --filter verdant exec vitest run test/context.test.ts`
Expected: FAIL: `context` is not a known command (citty prints usage, status 1 or 2).

- [ ] **Step 3: Write discovery and the command**

`packages/cli/src/discover.ts`:
```ts
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CliError } from './io.ts';
import { MARKER } from './staticSite.ts';

export const DISCOVERY_PATHS = ['verdant/schema.json', 'schema.json'] as const;

/**
 * The document to answer from: `--schema`, then `VERDANT_SCHEMA`, then ./verdant/schema.json, then ./schema.json.
 * An explicit flag or variable that does not exist is an error naming it; nothing found is an error that lists what
 * was tried and the command that would create one. `exitCode` 1: a missing document is not a usage error.
 */
export function discoverDocument(explicit: string | undefined, env: NodeJS.ProcessEnv, cwd: string): string {
  if (explicit !== undefined) { const p = resolve(cwd, explicit); if (!existsSync(p)) throw new CliError(`cannot read ${p} (--schema)`, 1); return p; }
  const fromEnv = env['VERDANT_SCHEMA'];
  if (fromEnv) { const p = resolve(cwd, fromEnv); if (!existsSync(p)) throw new CliError(`cannot read ${p} (VERDANT_SCHEMA)`, 1); return p; }
  for (const rel of DISCOVERY_PATHS) { const p = resolve(cwd, rel); if (existsSync(p)) return p; }
  throw new CliError(`no schema document found: pass --schema, set VERDANT_SCHEMA, or create one of ${DISCOVERY_PATHS.map((p) => `./${p}`).join(', ')}\n  create one with: verdant extract --host <host> --dbname <db> --user <user> -o verdant/schema.json`, 1);
}

/** Where the document would be written by a live first read: the discovered path, else ./verdant/schema.json. */
export function defaultDocumentPath(cwd: string): string {
  for (const rel of DISCOVERY_PATHS) { const p = resolve(cwd, rel); if (existsSync(p)) return p; }
  return resolve(cwd, DISCOVERY_PATHS[0]);
}

/** The static site the document belongs to, when it sits next to a build marker; the explorer link is made absolute to it. */
export function siteUrlFor(documentPath: string): string | null {
  const dir = dirname(documentPath);
  return existsSync(resolve(dir, MARKER)) ? pathToFileURL(dir + '/').href : null;
}
```

`packages/cli/src/commands/context.ts`:
```ts
import { defineCommand, type ArgsDef } from 'citty';
import { createContext, render, ContextError, type ContextOptions, type OutputFormat, type SchemaContext } from '@verdant/core';
import { readDocument, guarded, CliError } from '../io.ts';
import { discoverDocument, siteUrlFor } from '../discover.ts';
import { connectionArgs } from '../connection.ts';
import { loadContextDocument } from '../contextSource.ts';

const common = {
  schema: { type: 'string', description: 'Path to schema.json (default: $VERDANT_SCHEMA, ./verdant/schema.json, ./schema.json)' },
  format: { type: 'string', default: 'text', description: 'text | md | json' },
  budget: { type: 'string', description: 'Approximate token budget for the answer (default depends on the query)' },
  'stale-days': { type: 'string', description: 'Age in days after which the answer warns that the document is stale (default 7)' },
  live: { type: 'boolean', description: 'Extract from the database first (DATABASE_URL or PG* variables; connection flags imply this)' },
  ...connectionArgs('port'),
} satisfies ArgsDef;

type Common = { schema?: string; format: string; budget?: string; 'stale-days'?: string; live?: boolean } & Record<string, unknown>;

function options(args: Common): { format: OutputFormat; o: ContextOptions } {
  if (!['text', 'md', 'json'].includes(args.format)) throw new CliError(`invalid --format "${args.format}": use text, md or json`);
  const o: ContextOptions = { now: new Date().toISOString() };
  for (const [flag, key] of [['budget', 'budget'], ['stale-days', 'staleDays']] as const) {
    const v = args[flag]; if (v === undefined) continue;
    const n = Number(v); if (!/^\d+$/.test(String(v)) || n < 1) throw new CliError(`invalid --${flag} "${String(v)}": must be an integer >= 1`);
    o[key] = n;
  }
  return { format: args.format as OutputFormat, o };
}

/** Loads (or live-extracts) the document, builds the context, runs `q`, prints the answer. */
async function answer(args: Common, q: (ctx: SchemaContext, o: ContextOptions) => ReturnType<SchemaContext['overview']>): Promise<void> {
  const { format, o } = options(args);
  const path = await loadContextDocument(args, process.env, process.cwd());
  const doc = readDocument(path);
  const ctx = createContext(doc, { ...o, siteUrl: siteUrlFor(path) });
  try { process.stdout.write(render(q(ctx, o), format)); }
  catch (e) {
    if (e instanceof ContextError) throw new CliError(`${e.message}${e.nearest.length ? `; did you mean: ${e.nearest.join(', ')}` : ''}`);
    throw e;
  }
}
const depthOf = (v: unknown): 1 | 2 | 3 => { const n = Number(v ?? 1); if (![1, 2, 3].includes(n)) throw new CliError(`invalid --depth "${String(v)}": use 1, 2 or 3`); return n as 1 | 2 | 3; };

const overview = defineCommand({ meta: { name: 'overview', description: 'The schema in words: schemas, clusters by importance, hubs, junctions, findings summary' }, args: common, run: guarded((a: Common) => answer(a, (c) => c.overview())) });
const focus = defineCommand({ meta: { name: 'focus', description: 'One table: columns, keys, indexes, related tables within 1-3 hops, findings' }, args: { table: { type: 'positional', required: true, description: 'Table id, schema.name' }, depth: { type: 'string', default: '1', description: '1 | 2 | 3' }, ...common }, run: guarded((a: Common & { table: string; depth: string }) => answer(a, (c) => c.focus(a.table, depthOf(a.depth)))) });
const path = defineCommand({ meta: { name: 'path', description: 'The join path between two tables through declared foreign keys' }, args: { from: { type: 'positional', required: true, description: 'Table id' }, to: { type: 'positional', required: true, description: 'Table id' }, ...common }, run: guarded((a: Common & { from: string; to: string }) => answer(a, (c) => c.path(a.from, a.to))) });
const search = defineCommand({ meta: { name: 'search', description: 'Find tables and columns by name' }, args: { query: { type: 'positional', required: true, description: 'Name or part of one' }, ...common }, run: guarded((a: Common & { query: string }) => answer(a, (c) => c.search(a.query))) });
const findings = defineCommand({ meta: { name: 'findings', description: 'Cleanup findings for a table or a cluster, with evidence' }, args: { subject: { type: 'positional', required: true, description: 'Table id or cluster id' }, ...common }, run: guarded((a: Common & { subject: string }) => answer(a, (c) => c.findings(a.subject))) });

export default defineCommand({
  meta: { name: 'context', description: 'Budgeted schema answers for agents: overview, focus, path, search, findings' },
  subCommands: { overview, focus, path, search, findings },
});
```
The `discoverDocument` import is used by `contextSource.ts` (Task 9); for this task create `packages/cli/src/contextSource.ts` with the document-only path so the command compiles:
```ts
import { discoverDocument } from './discover.ts';

/** The document to answer from. Task 9 adds the live first read. */
export async function loadContextDocument(args: Record<string, unknown>, env: NodeJS.ProcessEnv, cwd: string): Promise<string> {
  return discoverDocument(args['schema'] as string | undefined, env, cwd);
}
```
Remove the unused `discoverDocument` import from `context.ts` if the linter flags it.

Register the command in `packages/cli/src/main.ts`: `import context from './commands/context.ts';` and add `context` to `subCommands`.

- [ ] **Step 4: Run the test and make it pass**

Run: `pnpm --filter verdant exec vitest run test/context.test.ts`
Expected: PASS (7 tests). If citty reports positional arguments after flags incorrectly, check that the test passes positionals before `--schema`; both orders should work with citty 0.1.6.

- [ ] **Step 5: Lint, typecheck, commit**

Run: `pnpm lint && pnpm typecheck`
```bash
git add packages/cli/src packages/cli/test/context.test.ts
git commit -m "feat(cli): verdant context command with document discovery"
```

---

### Task 9: Live first read for `context`

**Files:**
- Modify: `packages/cli/src/contextSource.ts`
- Test: `packages/cli/test/context-live.test.ts`

- [ ] **Step 1: Write the failing test**

`packages/cli/test/context-live.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dockerAvailable, usePostgres } from '../../core/test/helpers/docker-pg.ts';

const bin = fileURLToPath(new URL('../bin/verdant.mjs', import.meta.url));
const tinySql = fileURLToPath(new URL('../../core/fixtures/tiny-schema.sql', import.meta.url));
const baseEnv = () => { const env: Record<string, string> = {}; for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('PG') && k !== 'DATABASE_URL' && k !== 'VERDANT_SCHEMA') env[k] = v; return { ...env, PGPASSFILE: '/nonexistent/verdant-test-pgpass' }; };

describe.skipIf(!dockerAvailable())('verdant context with a live first read', () => {
  const pg = usePostgres();
  it('extracts, writes ./verdant/schema.json, answers, and never prints the password', () => {
    const url = pg.database([tinySql]);
    const dir = mkdtempSync(join(tmpdir(), 'verdant-ctx-live-'));
    const u = new URL(url); const pw = u.password; u.password = '';
    const r = spawnSync('node', [bin, 'context', 'focus', 'app.users', '--url', u.href, '--sslmode', 'disable'], { encoding: 'utf8', cwd: dir, env: { ...baseEnv(), PGPASSWORD: pw } });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/extracted \d{4}-\d{2}-\d{2} \(live\) · usage stats read/);
    expect(r.stdout).toContain('id integer NOT NULL');
    expect(existsSync(join(dir, 'verdant', 'schema.json'))).toBe(true);
    expect(r.stdout + r.stderr).not.toContain(pw);
    const second = spawnSync('node', [bin, 'context', 'overview'], { encoding: 'utf8', cwd: dir, env: baseEnv() });
    expect(second.status, second.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'verdant', 'schema.json'), 'utf8')).catalog.database.source).toBe('live');
  });
  it('a connection failure is masked and exits 2', () => {
    const r = spawnSync('node', [bin, 'context', 'overview', '--url', 'postgres://u:Secret-PW-1@127.0.0.1:1/db', '--connect-timeout', '1'], { encoding: 'utf8', env: baseEnv() });
    expect(r.status).toBe(2);
    expect(r.stdout + r.stderr).not.toContain('Secret-PW-1');
  });
});
```

- [ ] **Step 2: Run it and confirm the first test fails**

Run: `pnpm --filter verdant exec vitest run test/context-live.test.ts`
Expected: the first test fails because no document is found (exit 1); the second may already pass.

- [ ] **Step 3: Add the live path**

Replace `packages/cli/src/contextSource.ts`:
```ts
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { buildDocumentFromCatalog, extractLiveWithStats } from '@verdant/core';
import { connectionFailure, connectionFromArgs, hasConnectionFlags, printNotice } from './connection.ts';
import { defaultDocumentPath, discoverDocument } from './discover.ts';
import { writeDocument } from './io.ts';

/**
 * The document to answer from. With connection flags or --live, the database is extracted first and the document
 * written to the discovered path (or ./verdant/schema.json), so later queries are cheap; otherwise the document is
 * discovered on disk. Credentials follow the same rules as `extract`: no --password flag, masked errors.
 */
export async function loadContextDocument(args: Record<string, unknown>, env: NodeJS.ProcessEnv, cwd: string): Promise<string> {
  if (!args['live'] && !hasConnectionFlags(args)) return discoverDocument(args['schema'] as string | undefined, env, cwd);
  const conn = await connectionFromArgs(args, env, 'port');
  let doc;
  try { const { catalog, stats } = await extractLiveWithStats(conn, { stats: true, onNotice: printNotice }); doc = buildDocumentFromCatalog(catalog, {}, stats); }
  catch (e) { throw connectionFailure(e); }
  const target = (args['schema'] as string | undefined) ?? env['VERDANT_SCHEMA'] ?? defaultDocumentPath(cwd);
  mkdirSync(dirname(target), { recursive: true });
  writeDocument(target, doc);
  console.error(`wrote ${target}: ${doc.catalog.tables.length} tables, ${doc.analysis.findings.length} findings`);
  return target;
}
```
If `target` is relative (from `--schema`), resolve it against `cwd` first (`resolve(cwd, target)`).

- [ ] **Step 4: Run the test and make it pass**

Run: `pnpm --filter verdant exec vitest run test/context-live.test.ts`
Expected: PASS (2 tests). Then `docker volume ls -q | wc -l` before and after a second run must match.

- [ ] **Step 5: Commit**

```bash
git add packages/cli/src/contextSource.ts packages/cli/test/context-live.test.ts
git commit -m "feat(cli): context extracts from a live database first when connection flags are given"
```

---

### Task 10: `verdant mcp` stdio server

**Files:**
- Modify: `packages/cli/package.json` (add `"@modelcontextprotocol/sdk": "^1.32.2"` and `"zod": "^4.0.0"` to dependencies), `packages/cli/src/main.ts`
- Create: `packages/cli/src/commands/mcp.ts`, `packages/cli/src/mcpServer.ts`
- Test: `packages/cli/test/mcp.test.ts`

- [ ] **Step 1: Install the SDK**

```bash
pnpm --filter verdant add @modelcontextprotocol/sdk@^1.32.2 zod@^4.0.0
```
Confirm `packages/core/package.json` did not change and `pnpm --filter @verdant/core exec vitest run test/browser-entry.test.ts` still passes.

- [ ] **Step 2: Write the failing test**

`packages/cli/test/mcp.test.ts`:
```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const bin = fileURLToPath(new URL('../bin/verdant.mjs', import.meta.url));
const tiny = fileURLToPath(new URL('../../core/fixtures/tiny.json', import.meta.url));
const pagila = fileURLToPath(new URL('../../core/fixtures/pagila.json', import.meta.url));
const env = () => { const e: Record<string, string> = {}; for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('PG') && k !== 'DATABASE_URL' && k !== 'VERDANT_SCHEMA') e[k] = v; return e; };
type Result = { content: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };

describe('verdant mcp', () => {
  let client: Client; let docPath = ''; let stderr = '';
  beforeAll(async () => {
    docPath = join(mkdtempSync(join(tmpdir(), 'verdant-mcp-')), 'schema.json'); copyFileSync(tiny, docPath);
    const transport = new StdioClientTransport({ command: 'node', args: [bin, 'mcp', '--schema', docPath], env: env(), stderr: 'pipe' });
    transport.stderr?.on('data', (d: Buffer) => { stderr += d.toString(); });
    client = new Client({ name: 'test', version: '0' });
    await client.connect(transport);
  }, 30_000);
  afterAll(async () => { await client.close(); });

  it('lists the five tools with usage guidance', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['findings', 'focus', 'overview', 'path', 'search']);
    expect(tools.find((t) => t.name === 'overview')!.description).toMatch(/call .*overview.* first/i);
  });
  it('returns markdown text and the structured answer', async () => {
    const r = (await client.callTool({ name: 'focus', arguments: { table: 'app.users', depth: 2 } })) as Result;
    expect(r.isError).toBeFalsy();
    expect(r.content[0]!.text).toMatch(/^# focus — tiny\n/);
    expect(r.structuredContent).toMatchObject({ query: { kind: 'focus', args: { table: 'app.users', depth: 2 } }, explorerUrl: '?view=focus&t=app.users&d=2' });
    const o = (await client.callTool({ name: 'overview', arguments: { budget: 200 } })) as Result;
    expect((o.structuredContent as { tokens: number }).tokens).toBeLessThanOrEqual(200);
    expect(((await client.callTool({ name: 'path', arguments: { from: 'app.tasks', to: 'app.teams' } })) as Result).content[0]!.text).toContain('(2 hops)');
    expect(((await client.callTool({ name: 'search', arguments: { query: 'email' } })) as Result).content[0]!.text).toContain('app.users.email');
    expect(((await client.callTool({ name: 'findings', arguments: { subject: 'app.users' } })) as Result).content[0]!.text).toContain('Findings for app.users');
  });
  it('an unknown table is a tool error naming nearest matches', async () => {
    const r = (await client.callTool({ name: 'focus', arguments: { table: 'app.user' } })) as Result;
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/unknown table "app\.user".*app\.users/s);
  });
  it('picks up a rewritten document without a restart', async () => {
    writeFileSync(docPath, JSON.stringify(JSON.parse(require('node:fs').readFileSync(pagila, 'utf8'))));
    await new Promise((r) => setTimeout(r, 1500));
    const r = (await client.callTool({ name: 'overview', arguments: {} })) as Result;
    expect(r.content[0]!.text).toMatch(/^# overview — pagila\n/);
  });
  it('wrote nothing but protocol to stdout', () => {
    // The transport would have failed to parse any stray line; stderr may carry notices but never a document or password.
    expect(stderr).not.toMatch(/"catalog"/);
  });
});
```
Replace the `require('node:fs')` in the rewrite test with a top-level `import { readFileSync } from 'node:fs'` (ESM test files have no `require`).

- [ ] **Step 3: Run it and confirm it fails**

Run: `pnpm --filter verdant exec vitest run test/mcp.test.ts`
Expected: FAIL: the server process exits because `mcp` is not a command.

- [ ] **Step 4: Write the server**

`packages/cli/src/mcpServer.ts`:
```ts
import { watch, type FSWatcher } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createContext, renderMarkdown, ContextError, type ContextAnswer, type ContextOptions, type SchemaContext } from '@verdant/core';
import { readDocument } from './io.ts';
import { siteUrlFor } from './discover.ts';
import { CLI_VERSION } from './staticSite.ts';

const GUIDE = 'Answers are budgeted views of the extracted schema; each ends with what was omitted and the query that fetches it, and links to the explorer view it describes.';
const USAGE = 'Call overview first to learn the clusters and hubs, then focus or path for the tables you need, and search when you do not know an id.';
const log = (m: string) => { process.stderr.write(`verdant mcp: ${m}\n`); };

/** Loads the document, builds the context, and reloads both when the file changes (debounced; a bad rewrite keeps the old document). */
export class DocumentHolder {
  ctx: SchemaContext; database: string; private watcher: FSWatcher | null = null; private timer: NodeJS.Timeout | null = null;
  constructor(public path: string, private opts: () => ContextOptions) {
    const doc = readDocument(path); this.database = doc.catalog.database.name;
    this.ctx = createContext(doc, { siteUrl: siteUrlFor(path) });
  }
  watch(): void {
    try { this.watcher = watch(this.path, () => this.schedule()); } catch (e) { log(`cannot watch ${this.path}: ${(e as Error).message}`); }
  }
  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      try { const doc = readDocument(this.path); this.ctx = createContext(doc, { siteUrl: siteUrlFor(this.path) }); this.database = doc.catalog.database.name; log(`reloaded ${this.path} (${this.database})`); }
      catch (e) { log(`kept the previous document; reload failed: ${(e as Error).message}`); }
    }, 300);
  }
  options(extra: ContextOptions): ContextOptions { return { ...this.opts(), ...extra }; }
  close(): void { this.watcher?.close(); if (this.timer) clearTimeout(this.timer); }
}

const answerShape = { provenance: z.record(z.string(), z.unknown()), query: z.record(z.string(), z.unknown()), sections: z.array(z.unknown()), omitted: z.array(z.unknown()), explorerUrl: z.string(), tokens: z.number(), data: z.unknown().optional() };
const budget = z.number().int().positive().optional().describe('Approximate token budget for the answer');

export function buildServer(holder: DocumentHolder): McpServer {
  const server = new McpServer({ name: 'verdant', version: CLI_VERSION });
  const reply = (run: () => ContextAnswer) => {
    try { const a = run(); return { content: [{ type: 'text' as const, text: renderMarkdown(a) }], structuredContent: a as unknown as Record<string, unknown> }; }
    catch (e) {
      const msg = e instanceof ContextError ? `${e.message}${e.nearest.length ? `; did you mean: ${e.nearest.join(', ')}` : ''}` : (e as Error).message;
      return { content: [{ type: 'text' as const, text: msg }], isError: true };
    }
  };
  server.registerTool('overview', { title: 'Schema overview', description: `The schema in words: schemas, clusters by importance with their hubs, hub tables, junction tables and a findings summary. ${USAGE} ${GUIDE}`, inputSchema: { budget }, outputSchema: answerShape },
    async ({ budget }) => reply(() => holder.ctx.overview(holder.options({ ...(budget ? { budget } : {}) }))));
  server.registerTool('focus', { title: 'Table focus', description: `One table: columns, keys, indexes, related tables within 1-3 foreign-key hops with join columns, and its findings. ${GUIDE}`, inputSchema: { table: z.string().describe('Table id, schema.name'), depth: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional().describe('Hops of neighbourhood, default 1'), budget }, outputSchema: answerShape },
    async ({ table, depth, budget }) => reply(() => holder.ctx.focus(table, depth ?? 1, holder.options({ ...(budget ? { budget } : {}) }))));
  server.registerTool('path', { title: 'Join path', description: `The shortest join path between two tables through declared foreign keys, with alternatives; when none exists, name-based implied relationships are listed separately and must be verified. ${GUIDE}`, inputSchema: { from: z.string(), to: z.string(), budget }, outputSchema: answerShape },
    async ({ from, to, budget }) => reply(() => holder.ctx.path(from, to, holder.options({ ...(budget ? { budget } : {}) }))));
  server.registerTool('search', { title: 'Search names', description: `Find tables and columns by name or part of one; use it to get an id for focus, path or findings. ${GUIDE}`, inputSchema: { query: z.string(), budget }, outputSchema: answerShape },
    async ({ query, budget }) => reply(() => holder.ctx.search(query, holder.options({ ...(budget ? { budget } : {}) }))));
  server.registerTool('findings', { title: 'Cleanup findings', description: `Cleanup findings for a table or a cluster with severity, confidence and dated evidence. ${GUIDE}`, inputSchema: { subject: z.string().describe('Table id or cluster id'), budget }, outputSchema: answerShape },
    async ({ subject, budget }) => reply(() => holder.ctx.findings(subject, holder.options({ ...(budget ? { budget } : {}) }))));
  return server;
}

export async function serveStdio(holder: DocumentHolder): Promise<void> {
  holder.watch();
  const server = buildServer(holder);
  await server.connect(new StdioServerTransport());
  log(`serving ${holder.database} from ${holder.path}`);
  await new Promise<void>((resolve) => { process.stdin.on('close', resolve); process.on('SIGINT', resolve); process.on('SIGTERM', resolve); });
  holder.close();
}
```

`packages/cli/src/commands/mcp.ts`:
```ts
import { defineCommand } from 'citty';
import { guarded, CliError } from '../io.ts';
import { connectionArgs } from '../connection.ts';
import { loadContextDocument } from '../contextSource.ts';
import { DocumentHolder, serveStdio } from '../mcpServer.ts';

export default defineCommand({
  meta: { name: 'mcp', description: 'Run an MCP server over stdio that answers overview, focus, path, search and findings from the schema document' },
  args: {
    schema: { type: 'string', description: 'Path to schema.json (default: $VERDANT_SCHEMA, ./verdant/schema.json, ./schema.json)' },
    'stale-days': { type: 'string', description: 'Age in days after which answers warn that the document is stale (default 7)' },
    live: { type: 'boolean', description: 'Extract from the database first (DATABASE_URL or PG* variables; connection flags imply this)' },
    ...connectionArgs('port'),
  },
  run: guarded(async (args: Record<string, unknown>) => {
    const sd = args['stale-days']; const staleDays = sd === undefined ? undefined : Number(sd);
    if (staleDays !== undefined && (!/^\d+$/.test(String(sd)) || staleDays < 1)) throw new CliError('invalid --stale-days: must be an integer >= 1');
    const path = await loadContextDocument(args, process.env, process.cwd());
    const holder = new DocumentHolder(path, () => ({ now: new Date().toISOString(), ...(staleDays !== undefined ? { staleDays } : {}) }));
    await serveStdio(holder);
  }),
});
```
Register `mcp` in `packages/cli/src/main.ts`.

Two things to check in the SDK while writing this (its API has moved between minor versions): the exact import paths (`@modelcontextprotocol/sdk/server/mcp.js`, `.../server/stdio.js`, client `.../client/index.js`, `.../client/stdio.js`) and whether `registerTool` with `outputSchema` requires `structuredContent` on success (it does in 1.x; the error branch omits it and sets `isError`). Read `node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.d.ts` if a type error appears.

- [ ] **Step 5: Run the test and make it pass**

Run: `pnpm --filter verdant exec vitest run test/mcp.test.ts`
Expected: PASS (5 tests). If the reload test is flaky on macOS, raise the wait to 2500 ms once; if it still fails, switch `watch` to `watchFile(path, { interval: 500 }, …)` in `DocumentHolder` and document why in a comment.

- [ ] **Step 6: Lint, typecheck, full CLI suite, commit**

Run: `pnpm lint && pnpm typecheck && pnpm --filter verdant test`
```bash
git add packages/cli pnpm-lock.yaml
git commit -m "feat(cli): verdant mcp stdio server exposing the context queries"
```

---

### Task 11: Documentation and status

**Files:**
- Modify: `README.md` (new section after "Finding cleanup candidates": "Schema context for agents"), `AGENTS.md` (commands block and layout row for `packages/core/src/context`), `docs/STATUS.md` (move the stage from "Next stages" to "Done"; record test counts), `docs/superpowers/specs/2026-11-04-verdant-agent-context-design.md` (§5: note that a live read needs connection flags or `--live`, never the environment alone, and §4.2: the `(+N lines omitted)` form)

- [ ] **Step 1: README section**

Add under a new `## Schema context for agents` heading: what the five queries answer, the discovery order, one example per surface:
```
verdant context overview
verdant context focus public.film --depth 2 --format md
verdant context path public.customer public.film
verdant context search "payment" --format json
verdant context findings public --budget 300
verdant mcp --schema verdant/schema.json
```
Include the MCP client configuration snippet for Claude Code (`claude mcp add verdant -- node packages/cli/bin/verdant.mjs mcp --schema verdant/schema.json`) and a short paragraph on budgets, provenance and the explorer link. Say plainly that the live read needs connection flags or `--live` and writes `verdant/schema.json`.

- [ ] **Step 2: AGENTS.md and STATUS.md**

In `AGENTS.md` add `verdant context overview --schema packages/core/fixtures/pagila.json` and `verdant mcp --schema …` to the commands block, and a layout row for `packages/core/src/context` ("budgeted agent answers; pure; shared by the CLI and the MCP server"). In `docs/STATUS.md` add a Done row for the agent context stage with the final-review state, update the unit test counts, and remove the "Needs a plan" paragraph.

- [ ] **Step 3: Full verification**

Run, in order, and paste the summary lines into the task report:
```
pnpm lint
pnpm typecheck
pnpm test
VERDANT_ELK_TESTS=1 pnpm --filter @verdant/explorer test
pnpm --filter @verdant/explorer e2e:build && pnpm --filter @verdant/explorer e2e
pnpm --filter @verdant/core fixtures && git status --short packages/core/fixtures
git grep -n -i 'flow[e]rd'   # the old working name; the bracket keeps this line from matching itself
```
Expected: all green, fixtures unchanged, the last grep empty.

- [ ] **Step 4: Commit**

```bash
git add README.md AGENTS.md docs
git commit -m "docs: schema context for agents (context command and MCP server)"
```

---

## Self-review notes

- Spec §3.2 asks for truncation that never cuts mid-item and keeps the provenance line, first header and footer: `finalize` only removes whole items or whole detail blocks and renders header and footer unconditionally (Task 1).
- Spec §4.2 lists the focus truncation order; `focusDraft.truncation` follows it exactly and columns are never dropped (`min` equals the column count).
- Spec §4.3 says implied edges never appear inside a declared path: the `implied` section is only built when `shortestPaths` is empty (Task 4).
- Spec §5 discovery order is `discoverDocument` (Task 8); the live read is explicit (`--live` or flags) rather than triggered by `PGHOST` in the environment, which Task 11 records as a refinement so an agent's environment never causes an unexpected database connection.
- Spec §7: SDK in the CLI package only; `browser-entry.test.ts` guards core (Task 5, Task 10).
- Spec §8: links are checked against the explorer's own parser (Task 6).
- Spec §9 "unknown finding rules accepted" is **not** in this plan: it needs a change to `FindingRuleSchema` and the explorer's rule tables, which belongs in its own small task before the next findings stage. Noted in STATUS under open items.
- Spec §10 Docker live read: Task 9 uses the plain container; the read-only-role variant is already covered by `hosted.test.ts` for `extract`, which shares the code path.

## Execution notes

What changed from the plan as written while the tasks were executed and reviewed. The task bodies above are left as planned; the code and the spec carry the final form.

- `Draft.fullQuery` is the command for the query without a budget; the budget engine appends the exact `--budget N` hint (the untruncated size rounded up to the next 100) when it truncates, so no query builds a footer of its own.
- Stripped detail is marked with ` …` at the end of the item, and the stripped lines are counted in the footer (`14 detail lines for findings`), instead of the planned `(+N lines omitted)` form.
- A truncation step that would leave the answer no shorter (the footer or an "(N omitted)" line costs more than it saved) is undone, so no answer is longer than the untruncated one.
- `Section.dropped` records how many items the budget removed; a section emptied by the budget renders `- (N omitted)` rather than `- (none)`.
- Overview truncation drops junctions before clusters and keeps at least five clusters; a cluster's lead table is printed as `hub <id>` when analysis lists it as a hub and `top <id>` otherwise, and the cluster id is always shown.
- Unknown row estimates and sizes are left out of the text rather than printed as `?` or 0, so a schema-only document is not read as empty.
- Focus groups related tables by hop distance (`Direct relations`, `2 hops away`, `3 hops away`), farthest groups truncated first; join lines of the direct relations are kept over table count (at least five direct relations stay, then their join lines go).
- A relation whose other end is outside the extracted schemas is labelled `(outside the extracted schemas)` and keeps its full id.
- Indexes that back a primary key or unique constraint are not listed under Indexes; the keys section already names them.
- `shortestPaths` gained `preferNonAudit`, which enumerates shortest paths round by audit cost so routes with fewer audit hops come first; `path` uses it with `includeAudit: true`.
- Search reports the catalog kind of a table hit in its `data` (`table`, `view`, `materialized_view`, `partitioned`, `partition`; the text shows the comment, or the kind when there is none) and also lists matching types; its `fullQuery` quotes the query for a POSIX shell.
- `findings` resolves its subject as a cluster id, then a unique cluster name, then a table; an ambiguous cluster name lists the candidate ids; the section title says `cluster` or `table`.
- `ContextError.listed` tells the CLI and the MCP server that the message already names the nearest matches, so they are not repeated.
- The live read needs `--live` or a connection flag; `DATABASE_URL` and the `PG*` variables alone never trigger it, so an agent's environment cannot start a connection unexpectedly.
- Connection failures exit 2 through the same masked errors as `extract`; a missing or unparseable document exits 1.
- `writeDocument` writes through a temporary file and renames it over the target, so a watcher or an explorer site never reads a half-written document.
- The MCP server re-arms `fs.watch` after a rename-over (an editor or an atomic write replaces the inode), falls back to `fs.watchFile` polling when `fs.watch` fails, keeps the previous document when a reload does not parse, and exits when the client closes stdin.
- Spec §9 "unknown finding rules accepted" was not built, as the self-review notes anticipated; it stays an open item in `docs/STATUS.md`.
