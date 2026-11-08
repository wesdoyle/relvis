import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createContext, DEFAULT_BUDGETS, parseDocument, renderJson, renderMarkdown, renderText, tokensOf, type ContextAnswer, type ContextOptions, type SchemaContext } from '../src/index.ts';

const load = (n: string) => parseDocument(JSON.parse(readFileSync(new URL(`../fixtures/${n}.json`, import.meta.url), 'utf8')));
const tiny = load('tiny');
const pagila = load('pagila');
const big = load('synthetic-500');
const NOW = '2026-10-20T00:00:00Z';

/**
 * The synthetic-500 queries the determinism and budget checks run, each as a call on a context with options. The two
 * paths differ in shape: billing.invoice → core.users is a single hop, core.users → core.tenants has alternatives.
 */
const QUERIES: Record<string, (ctx: SchemaContext, o?: ContextOptions) => ContextAnswer> = {
  overview: (ctx, o) => ctx.overview(o),
  'focus core.tenants 2': (ctx, o) => ctx.focus('core.tenants', 2, o),
  'path billing.invoice core.users': (ctx, o) => ctx.path('billing.invoice', 'core.users', o),
  'path core.users core.tenants': (ctx, o) => ctx.path('core.users', 'core.tenants', o),
  'search note': (ctx, o) => ctx.search('note', o),
  'findings analytics:customer': (ctx, o) => ctx.findings('analytics:customer', o),
};

const UNLIMITED = 1_000_000;
const firstLine = (s: string): string => s.split('\n')[0]!;
const lastLine = (s: string): string => s.trimEnd().split('\n').at(-1)!;
const hintedBudget = (a: ContextAnswer): number => {
  const m = /--budget (\d+)$/.exec(a.omitted[0]!.query);
  expect(m, 'the omitted footer names a budget').not.toBeNull();
  return Number(m![1]);
};

describe('pinned renderings', () => {
  // The query runs inside the test, so a query that throws fails its own test rather than the whole file's collection.
  const pin = (name: string, answer: () => ContextAnswer) => {
    it(name, () => {
      const a = answer();
      expect(renderText(a)).toMatchSnapshot('text');
      expect(renderMarkdown(a)).toMatchSnapshot('md');
    });
  };

  describe('tiny', () => {
    const ctx = createContext(tiny, { now: NOW });
    pin('overview', () => ctx.overview());
    pin('focus app.users depth 2', () => ctx.focus('app.users', 2));
    pin('path app.tasks app.teams', () => ctx.path('app.tasks', 'app.teams'));
    pin('search email', () => ctx.search('email'));
    pin('findings app.users', () => ctx.findings('app.users'));
  });

  describe('pagila', () => {
    const ctx = createContext(pagila, { now: NOW });
    pin('overview', () => ctx.overview());
    pin('focus public.film depth 1', () => ctx.focus('public.film', 1));
    pin('focus public.payment_p2022_01 depth 1', () => ctx.focus('public.payment_p2022_01', 1));
    pin('path public.customer public.film', () => ctx.path('public.customer', 'public.film'));
    pin('search payment', () => ctx.search('payment'));
    pin('findings public', () => ctx.findings('public'));
  });
});

describe('determinism', () => {
  it('two contexts on synthetic-500 render byte-identical answers', () => {
    const run = (): string => {
      const ctx = createContext(big, { now: NOW });
      return Object.values(QUERIES).map((q) => {
        const a = q(ctx);
        return renderText(a) + renderMarkdown(a) + renderJson(a);
      }).join('\n');
    };
    expect(run()).toBe(run());
  });
});

describe('default budgets on synthetic-500', () => {
  const ctx = createContext(big, { now: NOW });
  const fits = (name: string, budget: number, a: () => ContextAnswer) => {
    it(`${name} fits in ${budget}`, () => {
      const answer = a();
      expect(answer.tokens, `${name} measured ${answer.tokens} tokens`).toBeLessThanOrEqual(budget);
    });
  };
  fits('overview', DEFAULT_BUDGETS.overview, () => ctx.overview());
  fits('focus core.tenants 1', DEFAULT_BUDGETS.focus[1], () => ctx.focus('core.tenants', 1));
  fits('focus billing.invoice 2', DEFAULT_BUDGETS.focus[2], () => ctx.focus('billing.invoice', 2));
  fits('path billing.invoice core.users', DEFAULT_BUDGETS.path, () => ctx.path('billing.invoice', 'core.users'));
  fits('search note', DEFAULT_BUDGETS.search, () => ctx.search('note'));
  fits('findings analytics:customer', DEFAULT_BUDGETS.findings, () => ctx.findings('analytics:customer'));
});

describe('budget honoured at every size', () => {
  const ctx = createContext(big, { now: NOW });
  for (const [name, q] of Object.entries(QUERIES)) {
    it(name, () => {
      const full = q(ctx, { budget: UNLIMITED });
      expect(full.omitted).toEqual([]);
      const fullText = renderText(full);
      const minimal = q(ctx, { budget: 1 });
      const steps = 12;
      const budgets = [...new Set(Array.from({ length: steps }, (_, i) => Math.round(1 + ((full.tokens - 1) * i) / (steps - 1))))].sort((a, b) => b - a);
      let previous = full.tokens;
      for (const budget of budgets) {
        const a = q(ctx, { budget });
        // The budget holds unless even the minimal form is over it (reporting a removal can cost more than it saves,
        // so the minimal form of a one-line answer is the whole answer); nothing is ever longer than the full answer,
        // and an answer that omits nothing is the full answer.
        expect(a.tokens, `${name} at budget ${budget}`).toBeLessThanOrEqual(Math.max(budget, minimal.tokens));
        expect(a.tokens).toBeLessThanOrEqual(full.tokens);
        if (a.omitted.length === 0) expect(a.tokens).toBe(full.tokens);
        // Shrinking the budget never grows the answer.
        expect(a.tokens, `${name}: budget ${budget} gave ${a.tokens} tokens, a larger budget gave ${previous}`).toBeLessThanOrEqual(previous);
        previous = a.tokens;
        const text = renderText(a);
        expect(a.tokens).toBe(tokensOf(text));
        // The provenance line is never cut, whatever the budget.
        expect(firstLine(text)).toBe(firstLine(fullText));
        expect(lastLine(text)).toMatch(/^Explorer: \?/);
        expect(lastLine(renderMarkdown(a))).toMatch(/^Explorer: \[open this view\]\(\?/);
        if (a.omitted.length) {
          const whole = q(ctx, { budget: hintedBudget(a) });
          expect(whole.omitted, `${name}: rerun at the hinted budget`).toEqual([]);
        }
      }
    });
  }
});

describe('truncation order', () => {
  it('focus at a third of its size keeps every column and loses direct relations first', () => {
    const ctx = createContext(big, { now: NOW });
    const full = ctx.focus('core.tenants', 1, { budget: UNLIMITED });
    const cut = ctx.focus('core.tenants', 1, { budget: Math.ceil(full.tokens / 3) });
    const section = (a: ContextAnswer, id: string) => a.sections.find((s) => s.id === id)!;
    expect(cut.omitted.length).toBeGreaterThan(0);
    expect(section(cut, 'columns').items).toEqual(section(full, 'columns').items);
    expect(section(cut, 'hop1').items.length).toBeLessThan(section(full, 'hop1').items.length);
  });
});
