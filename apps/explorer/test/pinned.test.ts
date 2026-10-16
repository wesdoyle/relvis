import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument, neighborhood } from '@flowerd/core/browser';
import { withPinned } from '../app/utils/pinned';
const doc = parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/tiny.json'), 'utf8')));
const opts = { depth: 1 as const, cap: 40, hidden: new Set<string>(), includeAudit: true, collapseJunctions: false, includeViews: false };
const nb = neighborhood(doc, 'app.teams', opts);
const outside = doc.catalog.tables.map((t) => t.id).filter((id) => !nb.tables.includes(id));
describe('withPinned', () => {
  it('returns the neighbourhood unchanged without pins', () => { expect(withPinned(doc, nb, new Set(), opts, 'app.teams')).toBe(nb); });
  it('adds a pinned table that has a relationship to a table in view, with that relationship', () => {
    const deeper = neighborhood(doc, 'app.teams', { ...opts, depth: 1 });
    const cand = doc.analysis.relationships.find((r) => (deeper.tables.includes(r.from) !== deeper.tables.includes(r.to)) && outside.includes(deeper.tables.includes(r.from) ? r.to : r.from));
    expect(cand).toBeDefined();
    if (!cand) return;
    const pin = deeper.tables.includes(cand.from) ? cand.to : cand.from;
    const out = withPinned(doc, deeper, new Set([pin]), opts, 'app.teams');
    expect(out.tables).toContain(pin); expect(out.relationships.some((r) => r.id === cand.id)).toBe(true);
  });
  it('ignores pins that are hidden, unknown or unconnected', () => {
    const pins = new Set(['nope.missing', ...outside]);
    const out = withPinned(doc, nb, pins, { ...opts, hidden: new Set(outside) }, 'app.teams');
    expect(out.tables).toEqual(nb.tables);
  });
  const cases: Array<[string, Partial<typeof opts>, string]> = [
    ['a capped neighbourhood', { cap: 2 }, 'app.teams'],
    ['junction collapse on, audit off', { collapseJunctions: true, includeAudit: false }, 'app.users'],
    ['junction collapse on, capped', { collapseJunctions: true, cap: 3 }, 'app.teams'],
  ];
  for (const [name, extra, focus] of cases) {
    it(`only adds pinned tables and their relationships with ${name}`, () => {
      const o = { ...opts, depth: 2 as const, ...extra };
      const base = neighborhood(doc, focus, o);
      const all = new Set(doc.catalog.tables.map((t) => t.id));
      const out = withPinned(doc, base, all, o, focus);
      expect(out.tables.slice(0, base.tables.length)).toEqual(base.tables);
      const added = new Set(out.tables.slice(base.tables.length));
      expect(out.relationships.slice(0, base.relationships.length)).toEqual(base.relationships);
      const newRels = out.relationships.slice(base.relationships.length);
      for (const r of newRels) {
        expect(added.has(r.from) || added.has(r.to)).toBe(true);
        if (!o.includeAudit) expect(r.audit).toBe(false);
      }
      if (o.collapseJunctions) for (const j of doc.analysis.junctions) if (j.table !== focus) expect(added.has(j.table)).toBe(false);
      // every added table is connected to the drawn set, and every relationship ends on a drawn table
      for (const r of out.relationships) { expect(out.tables).toContain(r.from); expect(out.tables).toContain(r.to); }
    });
  }
});
