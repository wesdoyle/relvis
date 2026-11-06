import type { SchemaDocument } from '../model/types.ts';
import { buildSearchIndex, search, type SearchIndex } from '../query/search.ts';
import { finalize } from './budget.ts';
import { DEFAULT_BUDGETS } from './common.ts';
import { findingsDraft } from './findingsQuery.ts';
import { focusDraft } from './focus.ts';
import { overviewDraft } from './overview.ts';
import { pathDraft } from './path.ts';
import { searchDraft } from './search.ts';
import type { ContextAnswer, ContextOptions, Draft } from './types.ts';

export type { ContextAnswer, ContextOptions, Draft, Item, Omission, OutputFormat, Provenance, QueryKind, Section, TruncationStep } from './types.ts';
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

/** How many tables an error about an unknown id offers as the nearest matches. */
const NEAREST = 5;

/** Columns outrank tables for many queries, so the tables are picked from a wider window of hits. */
const NEAREST_WINDOW = NEAREST * 10;

/**
 * The five agent queries over one document. Options given here hold for every call; a call's options override them,
 * and a budget neither gives falls back to the query's default. The search index, which search and every "nearest
 * match" error need, is built on first use and shared, so a long-lived server pays for it once per document load.
 * The document is read as given and must not be changed afterwards: a reload creates a new context.
 */
export function createContext(doc: SchemaDocument, base: ContextOptions = {}): SchemaContext {
  let index: SearchIndex | null = null;
  const sharedIndex = (): SearchIndex => (index ??= buildSearchIndex(doc));
  const nearest = (q: string): string[] => search(sharedIndex(), q, NEAREST_WINDOW).filter((h) => h.kind === 'table').slice(0, NEAREST).map((h) => h.id);
  const answer = (fallback: number, o: ContextOptions | undefined, draft: (opts: ContextOptions) => Draft): ContextAnswer => {
    const opts = { ...base, ...o, budget: o?.budget ?? base.budget ?? fallback };
    return finalize(draft(opts), doc, opts);
  };
  return {
    overview: (o) => answer(DEFAULT_BUDGETS.overview, o, (opts) => overviewDraft(doc, opts)),
    focus: (table, depth = 1, o) => answer(DEFAULT_BUDGETS.focus[depth], o, (opts) => focusDraft(doc, table, depth, opts, nearest)),
    path: (from, to, o) => answer(DEFAULT_BUDGETS.path, o, (opts) => pathDraft(doc, from, to, opts, nearest)),
    search: (query, o) => answer(DEFAULT_BUDGETS.search, o, (opts) => searchDraft(doc, sharedIndex(), query, opts)),
    findings: (subject, o) => answer(DEFAULT_BUDGETS.findings, o, (opts) => findingsDraft(doc, subject, opts, nearest)),
  };
}
