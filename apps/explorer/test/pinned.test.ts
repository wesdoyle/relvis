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
});
