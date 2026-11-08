import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument, type SchemaDocument } from '../src/index.ts';
import * as searchModule from '../src/query/search.ts';
import { createContext, DEFAULT_BUDGETS } from '../src/context/index.ts';
import { searchDraft } from '../src/context/search.ts';
import { findingsDraft } from '../src/context/findingsQuery.ts';
import { finalize, tokensOf } from '../src/context/budget.ts';
import { renderText } from '../src/context/render.ts';
import { ContextError, type ContextAnswer, type Draft, type Section } from '../src/context/types.ts';

// The facade must build the search index once per document; the module is wrapped so the builder can be counted.
vi.mock('../src/query/search.ts', async (importOriginal) => {
  const m = await importOriginal<typeof import('../src/query/search.ts')>();
  return { ...m, buildSearchIndex: vi.fn(m.buildSearchIndex) };
});

const load = (n: string) => parseDocument(JSON.parse(readFileSync(new URL(`../fixtures/${n}.json`, import.meta.url), 'utf8')));
const tiny = load('tiny');
const pagila = load('pagila');
const big = load('synthetic-500');
const NOW = '2026-10-20T00:00:00Z';
const nearest = () => ['app.users'];

const section = (d: Draft | ContextAnswer, id: string): Section => d.sections.find((s) => s.id === id)!;
const texts = (d: Draft | ContextAnswer, id: string): string[] => section(d, id).items.map((i) => i.text);
const index = (doc: SchemaDocument) => searchModule.buildSearchIndex(doc);
const unwrap = (fn: () => unknown): ContextError => {
  try { fn(); } catch (e) { return e as ContextError; }
  throw new Error('did not throw');
};

describe('search', () => {
  it('lists a column hit with its type, table and cluster', () => {
    const d = searchDraft(tiny, index(tiny), 'email', {});
    expect(d.kind).toBe('search');
    expect(d.args).toEqual({ query: 'email' });
    expect(d.sections.map((s) => s.id)).toEqual(['results']);
    const results = section(d, 'results');
    expect(results.title).toBe('Matches for "email" (1)');
    expect(results.noun).toBe('matches');
    expect(results.items).toEqual([{
      text: 'app.users.email · column text in app.users · cluster app',
      data: { kind: 'column', id: 'app.users.email', table: 'app.users', type: 'text', cluster: 'app' },
    }]);
    expect(d.explorerUrl).toBe('?q=email');
    expect(d.fullQuery).toBe("verdant context search 'email'");
    expect(d.truncation).toEqual([{ section: 'results', drop: 'items' }]);
    expect(searchDraft(tiny, index(tiny), 'email', { siteUrl: 'https://example.test/schema' }).explorerUrl).toBe('https://example.test/schema/index.html?q=email');

    const a = createContext(tiny, { now: NOW }).search('email');
    expect(a.query).toEqual({ kind: 'search', args: { query: 'email' } });
    expect(a.explorerUrl).toBe('?q=email');
    expect(a.omitted).toEqual([]);
    expect(renderText(a)).toBe([
      'tiny · extracted 2026-10-16 (dump) · no usage stats',
      '',
      'Matches for "email" (1)',
      '- app.users.email · column text in app.users · cluster app',
      '',
      'Explorer: ?q=email',
      '',
    ].join('\n'));
  });

  it('renders table hits with the search detail and the cluster, and type hits with their detail', () => {
    const d = searchDraft(tiny, index(tiny), 'users', {});
    expect(section(d, 'results').items[0]).toEqual({
      text: 'app.users · People who can log in · cluster app',
      data: { kind: 'table', id: 'app.users', cluster: 'app' },
    });
    const s = searchDraft(tiny, index(tiny), 'status', {});
    expect(texts(s, 'results')).toEqual([
      'app.users.status · column app.status in app.users · cluster app',
      'app.status · enum: active, disabled',
    ]);
    expect(section(s, 'results').items[1]!.data).toEqual({ kind: 'type', id: 'app.status' });
    // A view is a table hit whose detail is its kind.
    expect(section(searchDraft(tiny, index(tiny), 'open_tasks', {}), 'results').items[0]).toEqual({
      text: 'app.open_tasks · view · cluster app',
      data: { kind: 'view', id: 'app.open_tasks', cluster: 'app' },
    });
  });

  it('reaches a partition by its exact name and renders it as a table hit', () => {
    const d = searchDraft(pagila, index(pagila), 'payment_p2022_01', {});
    expect(section(d, 'results').items[0]).toEqual({
      text: 'public.payment_p2022_01 · partition · cluster public',
      data: { kind: 'partition', id: 'public.payment_p2022_01', cluster: 'public' },
    });
    expect(section(searchDraft(pagila, index(pagila), 'payment', {}), 'results').items[0]!.data).toEqual({ kind: 'partitioned', id: 'public.payment', cluster: 'public' });
  });

  it('names a table without a cluster', () => {
    const doc = structuredClone(tiny);
    delete doc.analysis.tableCluster['app.users'];
    expect(section(searchDraft(doc, index(doc), 'users', {}), 'results').items[0]).toEqual({ text: 'app.users · People who can log in · cluster (none)', data: { kind: 'table', id: 'app.users', cluster: null } });
    expect(section(searchDraft(doc, index(doc), 'email', {}), 'results').items[0]).toEqual({ text: 'app.users.email · column text in app.users · cluster (none)', data: { kind: 'column', id: 'app.users.email', table: 'app.users', type: 'text', cluster: null } });
  });

  it('caps the results at 20 and says so in the title only when there were more', () => {
    const d = searchDraft(big, index(big), 'id', {});
    expect(section(d, 'results').items).toHaveLength(20);
    expect(section(d, 'results').title).toBe('Matches for "id" (first 20 of more)');
    expect(texts(d, 'results')).toEqual(searchModule.search(index(big), 'id', 20).map((h) => expect.stringMatching(`^${h.id.replace(/\./g, '\\.')} · `)));
    expect(section(searchDraft(big, index(big), 'customer_event_28', {}), 'results').title).toMatch(/^Matches for "customer_event_28" \(\d+\)$/);
    // Exactly 20 matches is a plain count; one more and the title says the answer is a prefix.
    const doc = structuredClone(tiny);
    const column = (i: number) => ({ ...doc.catalog.columns[0]!, table: 'app.teams', name: `zq_${String(i).padStart(2, '0')}` });
    for (let i = 1; i <= 20; i++) doc.catalog.columns.push(column(i));
    expect(searchModule.search(index(doc), 'zq', 50)).toHaveLength(20);
    expect(section(searchDraft(doc, index(doc), 'zq', {}), 'results').title).toBe('Matches for "zq" (20)');
    doc.catalog.columns.push(column(21));
    const more = searchDraft(doc, index(doc), 'zq', {});
    expect(section(more, 'results').title).toBe('Matches for "zq" (first 20 of more)');
    expect(section(more, 'results').items).toHaveLength(20);
  });

  it('truncates the results under the budget and reports what went', () => {
    const full = finalize(searchDraft(big, index(big), 'id', {}), big, { now: NOW, budget: 1e9 });
    expect(full.omitted).toEqual([]);
    const hint = Math.ceil(full.tokens / 100) * 100;
    const a = finalize(searchDraft(big, index(big), 'id', {}), big, { now: NOW, budget: 120 });
    expect(a.tokens).toBeLessThanOrEqual(120);
    const kept = section(a, 'results').items.length;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(20);
    expect(section(a, 'results').dropped).toBe(20 - kept);
    expect(texts(a, 'results')).toEqual(texts(full, 'results').slice(0, kept));
    expect(a.omitted).toEqual([{ what: `${20 - kept} more matches`, query: `verdant context search 'id' --budget ${hint}` }]);
    expect(renderText(a)).toContain(`Omitted: ${20 - kept} more matches → verdant context search 'id' --budget ${hint}`);
    // A query that fits nothing comes back in its minimal form, the empty section saying how many it lost.
    const none = finalize(searchDraft(big, index(big), 'id', {}), big, { now: NOW, budget: 1 });
    expect(section(none, 'results').items).toEqual([]);
    expect(renderText(none)).toContain('Matches for "id" (first 20 of more)\n- (20 omitted)\n');
  });

  it('answers a query with no matches', () => {
    const d = searchDraft(tiny, index(tiny), 'zzzz_nothing', {});
    expect(section(d, 'results')).toEqual({ id: 'results', title: 'Matches for "zzzz_nothing" (0)', items: [], noun: 'matches' });
    expect(renderText(finalize(d, tiny, { now: NOW, budget: 300 }))).toContain('Matches for "zzzz_nothing" (0)\n- (none)\n');
  });

  it('quotes the query for a POSIX shell in the full command', () => {
    const d = searchDraft(tiny, index(tiny), 'col:"email"', {});
    expect(d.fullQuery).toBe('verdant context search \'col:"email"\'');
    expect(d.explorerUrl).toBe('?q=col%3A%22email%22');
    expect(searchDraft(tiny, index(tiny), "it's $HOME", {}).fullQuery).toBe("verdant context search 'it'\\''s $HOME'");
  });

  it('keeps a multi-line query on one title line', () => {
    const d = searchDraft(tiny, index(tiny), 'email\nusers', {});
    expect(d.args).toEqual({ query: 'email\nusers' });
    expect(section(d, 'results').title).toBe('Matches for "email users" (0)');
    expect(d.explorerUrl).toBe('?q=email%0Ausers');
  });

  it('trims the query and rejects an empty one', () => {
    const d = searchDraft(tiny, index(tiny), '  email ', {});
    expect(d.args).toEqual({ query: 'email' });
    expect(section(d, 'results').title).toBe('Matches for "email" (1)');
    for (const q of ['', '   ', '\n']) {
      const e = unwrap(() => searchDraft(tiny, index(tiny), q, {}));
      expect(e).toBeInstanceOf(ContextError);
      expect(e).toMatchObject({ code: 'bad-argument', nearest: [] });
    }
    expect(unwrap(() => createContext(tiny, { now: NOW }).search(' '))).toMatchObject({ code: 'bad-argument' });
  });

  it('does not depend on the order the document lists things in', () => {
    for (const [doc, q] of [[tiny, 'users'], [tiny, 'status'], [pagila, 'payment'], [big, 'id'], [big, 'customer']] as const) {
      const shuffled = structuredClone(doc);
      shuffled.catalog.tables.reverse();
      shuffled.catalog.columns.reverse();
      shuffled.catalog.types.reverse();
      shuffled.analysis.findings.reverse();
      shuffled.analysis.clusters.reverse();
      expect(searchDraft(shuffled, index(shuffled), q, {}), q).toEqual(searchDraft(doc, index(doc), q, {}));
    }
  });
});

describe('findings', () => {
  it('lists a table\'s findings with severity, confidence, summary and evidence', () => {
    const d = findingsDraft(big, 'analytics.customer_event_28', {}, nearest);
    expect(d.kind).toBe('findings');
    expect(d.args).toEqual({ subject: 'analytics.customer_event_28' });
    expect(d.sections.map((s) => s.id)).toEqual(['findings']);
    const s = section(d, 'findings');
    expect(s.title).toBe('Findings for table analytics.customer_event_28 (1)');
    expect(s.noun).toBe('findings');
    expect(s.items).toEqual([{
      text: 'unused-table analytics.customer_event_28 · severity high · confidence high — No reads and no writes in the statistics window.',
      detail: [expect.stringContaining('212 days'), expect.stringContaining('212 days')],
      data: { id: 'unused-table:analytics.customer_event_28', rule: 'unused-table', table: 'analytics.customer_event_28', severity: 'high', confidence: 'high' },
    }]);
    expect(d.explorerUrl).toBe('?view=focus&t=analytics.customer_event_28&lens=cleanup');
    expect(d.fullQuery).toBe('verdant context findings analytics.customer_event_28');
    expect(d.truncation).toEqual([{ section: 'findings', drop: 'detail' }, { section: 'findings', drop: 'items' }]);
    expect(findingsDraft(big, 'analytics.customer_event_28', { siteUrl: 'https://example.test/schema' }, nearest).explorerUrl).toBe('https://example.test/schema/index.html?view=focus&t=analytics.customer_event_28&lens=cleanup');

    const a = createContext(big, { now: NOW }).findings('analytics.customer_event_28');
    expect(a.query).toEqual({ kind: 'findings', args: { subject: 'analytics.customer_event_28' } });
    expect(a.sections[0]!.items[0]!.text).toMatch(/^unused-table analytics\.customer_event_28 · severity high · confidence high — /);
    expect(a.sections[0]!.items[0]!.detail).toHaveLength(2);
    expect(a.sections[0]!.items[0]!.detail).toEqual([expect.stringContaining('212 days'), expect.stringContaining('212 days')]);
    expect(a.explorerUrl).toBe('?view=focus&t=analytics.customer_event_28&lens=cleanup');
  });

  it('sorts a table\'s findings as the panel does, then by id', () => {
    const d = findingsDraft(pagila, 'public.film', {}, nearest);
    expect(section(d, 'findings').items.map((i) => i.data!['id'])).toEqual(['unused-table:public.film', 'unused-index:public.film.idx_fk_language_id']);
    // Both findings are high/medium: the subject id orders them. A later finding with a higher severity goes first.
    const doc = structuredClone(pagila);
    const f = doc.analysis.findings.find((x) => x.id === 'unused-index:public.film.idx_fk_language_id')!;
    f.severity = 'low';
    doc.analysis.findings.push({ ...f, id: 'empty-table:public.film', rule: 'empty-table', subject: { kind: 'table', id: 'public.film', table: 'public.film' }, severity: 'high', confidence: 'high' });
    expect(section(findingsDraft(doc, 'public.film', {}, nearest), 'findings').items.map((i) => i.data!['id'])).toEqual(['empty-table:public.film', 'unused-table:public.film', 'unused-index:public.film.idx_fk_language_id']);
  });

  it('groups a cluster\'s findings by table in importance order, then as the panel sorts them', () => {
    const d = findingsDraft(big, 'analytics:customer', {}, nearest);
    expect(d.args).toEqual({ subject: 'analytics:customer' });
    expect(section(d, 'findings').title).toBe('Findings for cluster analytics:customer (1)');
    expect(texts(d, 'findings')).toEqual(['unused-table analytics.customer_event_28 · severity high · confidence high — No reads and no writes in the statistics window.']);
    expect(d.explorerUrl).toBe('?c=analytics%3Acustomer&lens=cleanup');
    expect(d.fullQuery).toBe('verdant context findings analytics:customer');

    for (const [doc, id] of [[big, 'core:tenants'], [big, 'catalog:device'], [pagila, 'public']] as const) {
      const items = section(findingsDraft(doc, id, {}, nearest), 'findings').items;
      expect(items.length, id).toBeGreaterThan(3);
      const tables = items.map((i) => i.data!['table'] as string);
      const imp = doc.analysis.importance;
      for (let i = 1; i < tables.length; i++) expect(imp[tables[i - 1]!]! >= imp[tables[i]!]!, `${id}: ${tables[i - 1]} before ${tables[i]}`).toBe(true);
    }
    // pagila: all findings of the one cluster, the partitions' index findings grouped under public.payment.
    const a = createContext(pagila, { now: NOW }).findings('public', { budget: 1e9 });
    expect(a.explorerUrl).toBe('?c=public&lens=cleanup');
    expect(section(a, 'findings').title).toBe('Findings for cluster public (15)');
    expect(section(a, 'findings').items.filter((i) => i.data!['table'] === 'public.payment').map((i) => i.data!['id'])).toEqual([
      'unused-index:public.payment_p2022_03.idx_fk_payment_p2022_03_customer_id',
      'unused-index:public.payment_p2022_03.payment_p2022_03_customer_id_idx',
      'unused-index:public.payment_p2022_04.payment_p2022_04_customer_id_idx',
    ]);
    // A table's findings stay together, in panel order, wherever its importance places the group.
    const film = texts(a, 'findings').map((t, i) => [t, i] as const).filter(([t]) => / public\.film(\.| )/.test(t));
    expect(film.map(([t]) => t)).toEqual([
      'unused-table public.film · severity high · confidence medium — No reads on this replica in the statistics window.',
      'unused-index public.film.idx_fk_language_id · severity high · confidence medium — Index idx_fk_language_id is never used.',
    ]);
    expect(film[1]![1]).toBe(film[0]![1] + 1);
  });

  it('resolves a cluster by id first, then by a name that matches exactly one cluster', () => {
    expect(findingsDraft(big, 'ticket', {}, nearest).args).toEqual({ subject: 'analytics:ticket' });
    expect(findingsDraft(big, 'order (invoice)', {}, nearest).args).toEqual({ subject: 'billing:order-2' });
    expect(findingsDraft(big, 'billing:order-2', {}, nearest).args).toEqual({ subject: 'billing:order-2' });
    // A name shared by several clusters is ambiguous: the ids are offered as the nearest matches.
    const e = unwrap(() => findingsDraft(big, 'customer', {}, nearest));
    expect(e).toBeInstanceOf(ContextError);
    expect(e).toMatchObject({ code: 'unknown-subject', nearest: ['analytics:customer', 'billing:customer', 'catalog:customer', 'core:customer', 'crm:customer', 'ops:customer'], listed: true });
    expect(e.message).toBe('cluster name "customer" matches several clusters: analytics:customer, billing:customer, catalog:customer, core:customer, crm:customer, ops:customer; use the id');
  });

  it('folds a partition subject to its root and keeps the findings on the partitions\' indexes', () => {
    const d = findingsDraft(pagila, 'public.payment_p2022_01', {}, nearest);
    expect(d.args).toEqual({ subject: 'public.payment' });
    expect(d.explorerUrl).toBe('?view=focus&t=public.payment&lens=cleanup');
    expect(d.fullQuery).toBe('verdant context findings public.payment');
    const items = section(d, 'findings').items;
    // The note is in the title, never among the evidence lines.
    expect(section(d, 'findings').title).toBe('Findings for table public.payment (3) (public.payment_p2022_01 is a partition of public.payment; showing the root)');
    expect(items.map((i) => i.data)).toEqual([
      { id: 'unused-index:public.payment_p2022_03.idx_fk_payment_p2022_03_customer_id', rule: 'unused-index', table: 'public.payment', severity: 'medium', confidence: 'medium' },
      { id: 'unused-index:public.payment_p2022_03.payment_p2022_03_customer_id_idx', rule: 'unused-index', table: 'public.payment', severity: 'medium', confidence: 'medium' },
      { id: 'unused-index:public.payment_p2022_04.payment_p2022_04_customer_id_idx', rule: 'unused-index', table: 'public.payment', severity: 'medium', confidence: 'medium' },
    ]);
    expect(items[0]!.text).toBe('unused-index public.payment_p2022_03.idx_fk_payment_p2022_03_customer_id · severity medium · confidence medium — Index idx_fk_payment_p2022_03_customer_id is never used.');
    expect(items[0]!.detail).toEqual([
      'Index idx_fk_payment_p2022_03_customer_id never scanned in 212 days (counters since 2026-03-18); 5.7 MB.',
      'Reads counted on this replica only; reads on the primary are not included.',
    ]);
    expect(items[1]!.detail).toHaveLength(2);
    // The root itself answers the same without the note.
    expect(findingsDraft(pagila, 'public.payment', {}, nearest).sections).toEqual([{ ...section(d, 'findings'), title: 'Findings for table public.payment (3)' }]);
    expect(createContext(pagila, { now: NOW }).findings('public.payment_p2022_01').query.args['subject']).toBe('public.payment');
  });

  it('renders a subject with no findings as an empty section', () => {
    const t = findingsDraft(tiny, 'app.users', {}, nearest);
    expect(section(t, 'findings')).toEqual({ id: 'findings', title: 'Findings for table app.users (0)', items: [], noun: 'findings' });
    expect(renderText(finalize(t, tiny, { now: NOW, budget: 600 }))).toBe([
      'tiny · extracted 2026-10-16 (dump) · no usage stats',
      '',
      'Findings for table app.users (0)',
      '- (none)',
      '',
      'Explorer: ?view=focus&t=app.users&lens=cleanup',
      '',
    ].join('\n'));
    const c = findingsDraft(big, 'analytics:order', {}, nearest);
    expect(section(c, 'findings')).toEqual({ id: 'findings', title: 'Findings for cluster analytics:order (0)', items: [], noun: 'findings' });
    expect(c.explorerUrl).toBe('?c=analytics%3Aorder&lens=cleanup');
    // A partition of a root without findings still gets the note, in the title, which no budget removes.
    const doc = structuredClone(pagila);
    doc.analysis.findings = doc.analysis.findings.filter((f) => !f.subject.table.startsWith('public.payment'));
    const p = findingsDraft(doc, 'public.payment_p2022_02', {}, nearest);
    expect(section(p, 'findings')).toEqual({ id: 'findings', title: 'Findings for table public.payment (0) (public.payment_p2022_02 is a partition of public.payment; showing the root)', items: [], noun: 'findings' });
    expect(renderText(finalize(p, doc, { now: NOW, budget: 1 }))).toContain('\nFindings for table public.payment (0) (public.payment_p2022_02 is a partition of public.payment; showing the root)\n- (none)\n');
  });

  it('rejects an unknown subject with the nearest tables', () => {
    const e = unwrap(() => findingsDraft(tiny, 'app.usr', {}, (q) => [`${q.slice(0, -1)}ers`]));
    expect(e).toBeInstanceOf(ContextError);
    expect(e).toMatchObject({ code: 'unknown-subject', nearest: ['app.users'], message: 'unknown table or cluster "app.usr"', listed: false });
    const viaContext = unwrap(() => createContext(tiny, { now: NOW }).findings('app.usr'));
    expect(viaContext).toMatchObject({ code: 'unknown-subject' });
    expect(viaContext.nearest).toContain('app.users');
  });

  it('never returns more than the untruncated answer, measures what it returns, and hints a budget that returns it whole', () => {
    for (const [doc, subject] of [[big, 'analytics:customer'], [big, 'core:tenants'], [pagila, 'public']] as const) {
      const at = (budget: number) => finalize(findingsDraft(doc, subject, {}, nearest), doc, { now: NOW, budget });
      const full = at(1e9);
      expect(full.omitted, subject).toEqual([]);
      const hint = Math.ceil(full.tokens / 100) * 100;
      expect(at(hint).omitted, subject).toEqual([]);
      let detailGone = false;
      for (let budget = 1; budget <= full.tokens; budget += 50) {
        const a = at(budget);
        expect(a.tokens, `${subject} at ${budget}`).toBeLessThanOrEqual(full.tokens);
        expect(a.tokens, `${subject} at ${budget}`).toBe(tokensOf(renderText(a)));
        expect(a.omitted.map((o) => o.query), `${subject} at ${budget}`).toEqual(a.omitted.map(() => `verdant context findings ${subject} --budget ${hint}`));
        // Evidence goes before findings do: an item is only dropped once no kept item has detail left.
        const s = section(a, 'findings');
        if (s.dropped) expect(s.items.every((i) => i.detail === undefined), `${subject} at ${budget}`).toBe(true);
        if (s.items.length) detailGone ||= s.items.every((i) => i.detail === undefined);
      }
      // A lone finding loses its evidence and the item together: reporting stripped lines costs more than they save.
      if (section(full, 'findings').items.length > 1) expect(detailGone, subject).toBe(true);
    }
  });

  it('does not depend on the order the document lists things in', () => {
    for (const [doc, subject] of [[big, 'analytics:customer'], [big, 'core:tenants'], [big, 'ticket'], [pagila, 'public'], [pagila, 'public.payment_p2022_01'], [pagila, 'public.film']] as const) {
      const shuffled = structuredClone(doc);
      shuffled.catalog.tables.reverse();
      shuffled.catalog.columns.reverse();
      shuffled.analysis.findings.reverse();
      shuffled.analysis.clusters.reverse();
      for (const c of shuffled.analysis.clusters) c.tables.reverse();
      expect(findingsDraft(shuffled, subject, {}, nearest), subject).toEqual(findingsDraft(doc, subject, {}, nearest));
    }
  });
});

describe('createContext', () => {
  it('answers every query from one document', () => {
    const ctx = createContext(tiny, { now: NOW });
    expect(ctx.overview().query.kind).toBe('overview');
    expect(ctx.focus('app.users', 2).query.args).toEqual({ table: 'app.users', depth: 2 });
    expect(ctx.focus('app.users').query.args).toEqual({ table: 'app.users', depth: 1 });
    expect(ctx.path('app.tasks', 'app.teams').query).toEqual({ kind: 'path', args: { from: 'app.tasks', to: 'app.teams' } });
    expect(ctx.search('email').query).toEqual({ kind: 'search', args: { query: 'email' } });
    expect(ctx.findings('app.users').query).toEqual({ kind: 'findings', args: { subject: 'app.users' } });
    for (const a of [ctx.overview(), ctx.focus('app.users'), ctx.path('app.tasks', 'app.teams'), ctx.search('email'), ctx.findings('app.users')]) {
      expect(a.provenance.database).toBe('tiny');
      expect(a.tokens).toBe(tokensOf(renderText(a)));
    }
  });

  it('builds the search index once, on first use, and shares it across queries', () => {
    const build = vi.mocked(searchModule.buildSearchIndex);
    build.mockClear();
    const ctx = createContext(big, { now: NOW });
    ctx.overview();
    ctx.focus('core.tenants');
    expect(build).not.toHaveBeenCalled();
    ctx.search('tenant');
    expect(build).toHaveBeenCalledTimes(1);
    ctx.search('customer');
    ctx.findings('core.tenants');
    expect(() => ctx.focus('core.tenant')).toThrow(ContextError);
    expect(() => ctx.path('core.tenant', 'core.users')).toThrow(ContextError);
    expect(() => ctx.findings('core.tenant')).toThrow(ContextError);
    expect(build).toHaveBeenCalledTimes(1);
    expect(build).toHaveBeenCalledWith(big);
    // Another context over the same document builds its own.
    createContext(big, { now: NOW }).search('tenant');
    expect(build).toHaveBeenCalledTimes(2);
  });

  it('offers the nearest tables from the shared index when an id is unknown', () => {
    const ctx = createContext(big, { now: NOW });
    const expected = searchModule.search(searchModule.buildSearchIndex(big), 'core.tenant', 50).filter((h) => h.kind === 'table').slice(0, 5).map((h) => h.id);
    expect(expected).toEqual(['core.tenants']);
    expect(unwrap(() => ctx.focus('core.tenant')).nearest).toEqual(expected);
    expect(unwrap(() => ctx.path('core.users', 'core.tenant')).nearest).toEqual(expected);
    expect(unwrap(() => ctx.findings('core.tenant')).nearest).toEqual(expected);
    // Columns named after a table outrank it, so the tables are taken from a wider window than five hits.
    expect(searchModule.search(searchModule.buildSearchIndex(big), 'customer_event', 5).every((h) => h.kind === 'column')).toBe(true);
    const e = unwrap(() => ctx.focus('customer_event'));
    expect(e).toMatchObject({ code: 'unknown-table' });
    expect(e.nearest).toHaveLength(5);
    expect(e.nearest.every((id) => id.endsWith('.customer_event_28'))).toBe(true);
  });

  it('applies the query\'s default budget unless a call or the base options give one', () => {
    const ctx = createContext(big, { now: NOW });
    const idx = searchModule.buildSearchIndex(big);
    expect(ctx.search('id')).toEqual(finalize(searchDraft(big, idx, 'id', {}), big, { now: NOW, budget: DEFAULT_BUDGETS.search }));
    expect(ctx.search('id').omitted).not.toEqual([]);
    expect(ctx.search('id', { budget: 1e9 }).omitted).toEqual([]);
    expect(ctx.findings('core:tenants')).toEqual(finalize(findingsDraft(big, 'core:tenants', {}, nearest), big, { now: NOW, budget: DEFAULT_BUDGETS.findings }));
    const focus = (depth: 1 | 2 | 3) => ctx.focus('core.tenants', depth);
    for (const depth of [1, 2, 3] as const) {
      expect(focus(depth).omitted[0]?.query, `depth ${depth}`).toMatch(/--budget \d+$/);
      expect(focus(depth).tokens, `depth ${depth}`).toBeLessThanOrEqual(DEFAULT_BUDGETS.focus[depth]);
    }
    expect(ctx.focus('core.tenants', 3, { budget: 1e9 }).omitted).toEqual([]);
    expect(ctx.overview().tokens).toBeLessThanOrEqual(DEFAULT_BUDGETS.overview);
    expect(ctx.overview({ budget: 1e9 }).omitted).toEqual([]);
    expect(ctx.path('core.users', 'core.tenants').tokens).toBeLessThanOrEqual(DEFAULT_BUDGETS.path);
    // A base budget stands for every query; a call still overrides it.
    const wide = createContext(big, { now: NOW, budget: 1e9 });
    expect(wide.search('id').omitted).toEqual([]);
    expect(wide.overview().omitted).toEqual([]);
    expect(wide.search('id', { budget: DEFAULT_BUDGETS.search })).toEqual(ctx.search('id'));
  });

  it('applies the base options to every query and lets a call override them', () => {
    const base = { now: '2026-10-19T00:00:00Z', staleDays: 2, siteUrl: 'https://example.test/schema' };
    const ctx = createContext(tiny, base);
    const answers = [ctx.overview(), ctx.focus('app.users'), ctx.path('app.tasks', 'app.teams'), ctx.search('email'), ctx.findings('app.users')];
    for (const a of answers) {
      expect(a.explorerUrl).toMatch(/^https:\/\/example\.test\/schema\/index\.html\?/);
      expect(a.provenance).toMatchObject({ ageDays: 3, stale: true });
      expect(renderText(a)).toContain('warning: this document is 3 days old');
    }
    expect(ctx.search('email', { staleDays: 30 }).provenance.stale).toBe(false);
    expect(ctx.search('email', { now: '2026-10-16T12:00:00Z' }).provenance.ageDays).toBe(0);
    expect(ctx.search('email', { siteUrl: null }).explorerUrl).toBe('?q=email');
    expect(createContext(tiny).search('email').provenance).toMatchObject({ ageDays: 0, stale: false });
  });
});
