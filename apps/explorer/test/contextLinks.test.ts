import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createContext, parseDocument, type ContextAnswer, type SchemaDocument } from '@verdant/core/browser';
import { parseViewState, type ViewState } from '../app/utils/viewState';

/**
 * Every explorer link a context answer carries is parsed with the explorer's own view-state parser against the same
 * document: the link must open the view the answer describes, and must not leave a notice behind.
 */
const load = (f: string) => parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), `../../packages/core/fixtures/${f}`), 'utf8')));
const synthetic = load('synthetic-500.json');
const pagila = load('pagila.json');

const known = (doc: SchemaDocument) => ({ tables: new Set(doc.catalog.tables.map((t) => t.id)), clusters: new Set(doc.analysis.clusters.map((c) => c.id)) });
/** The link's query as the explorer receives it; a relative link resolves against a stand-in site root. */
const query = (url: string): Record<string, string> => {
  expect(url, 'a link always carries a query').toContain('?');
  return Object.fromEntries(new URL(url, 'file:///').searchParams);
};
const lands = (doc: SchemaDocument, a: ContextAnswer): ViewState => {
  const { state, notices } = parseViewState(query(a.explorerUrl), known(doc));
  expect(notices).toEqual([]);
  return state;
};

describe('context answers link to parseable explorer views', () => {
  const ctx = createContext(synthetic);

  it('overview opens the map', () => {
    expect(lands(synthetic, ctx.overview())).toMatchObject({ view: 'map', t: null, c: null, path: null, q: null, lens: 'structure' });
  });

  it('focus opens the table at its depth', () => {
    const deep = ctx.focus('core.tenants', 2);
    expect(lands(synthetic, deep)).toMatchObject({ view: 'focus', t: 'core.tenants', d: 2, lens: 'structure' });

    const shallow = ctx.focus('core.tenants', 1);
    expect(query(shallow.explorerUrl)).not.toHaveProperty('d');
    expect(lands(synthetic, shallow)).toMatchObject({ view: 'focus', t: 'core.tenants', d: 1 });
  });

  it('focus shows views only when the answer lists one', () => {
    // The explorer hides views by default; a link whose answer lists a view asks for them, and one that lists none leaves the default.
    const isView = (doc: SchemaDocument, id: string) => ['view', 'materialized_view'].includes(doc.catalog.tables.find((t) => t.id === id)!.kind);
    const listsView = (doc: SchemaDocument, a: ContextAnswer) => a.sections.filter((s) => s.id.startsWith('hop')).some((s) => s.items.some((i) => isView(doc, i.data!['id'] as string)));

    const film = createContext(pagila).focus('public.film', 1);
    expect(listsView(pagila, film)).toBe(true);
    expect(lands(pagila, film)).toMatchObject({ view: 'focus', t: 'public.film', d: 1, views: true });

    const tenants = ctx.focus('core.tenants', 2);
    expect(listsView(synthetic, tenants)).toBe(false);
    expect(query(tenants.explorerUrl)).not.toHaveProperty('views');
    expect(lands(synthetic, tenants)).toMatchObject({ view: 'focus', t: 'core.tenants', d: 2, views: false });
  });

  it('path opens the path between the two tables', () => {
    expect(lands(synthetic, ctx.path('billing.invoice', 'core.tenants')).path).toEqual(['billing.invoice', 'core.tenants']);
  });

  it('search carries the query through the URL, spaces and colons included', () => {
    expect(lands(synthetic, ctx.search('tenant')).q).toBe('tenant');
    expect(lands(synthetic, ctx.search('billing: invoice note')).q).toBe('billing: invoice note');
  });

  it('findings open the cleanup lens on the table or the cluster', () => {
    expect(lands(synthetic, ctx.findings('core.tenants'))).toMatchObject({ view: 'focus', t: 'core.tenants', lens: 'cleanup' });
    expect(lands(synthetic, ctx.findings('analytics:customer'))).toMatchObject({ view: 'map', c: 'analytics:customer', lens: 'cleanup' });
  });

  it('a partition focus links to its root', () => {
    expect(lands(pagila, createContext(pagila).focus('public.payment_p2022_01'))).toMatchObject({ view: 'focus', t: 'public.payment', d: 1 });
  });

  it('a site URL makes the link absolute to index.html with the same query', () => {
    const site = createContext(synthetic, { siteUrl: 'file:///tmp/site/' });
    const a = site.focus('core.tenants', 2);
    expect(a.explorerUrl.startsWith('file:///tmp/site/index.html?')).toBe(true);
    expect(query(a.explorerUrl)).toEqual(query(ctx.focus('core.tenants', 2).explorerUrl));
    expect(lands(synthetic, a)).toMatchObject({ view: 'focus', t: 'core.tenants', d: 2 });

    const search = site.search('billing: invoice note');
    expect(search.explorerUrl.startsWith('file:///tmp/site/index.html?')).toBe(true);
    expect(lands(synthetic, search).q).toBe('billing: invoice note');
  });
});
