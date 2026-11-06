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
    // A stripped detail block leaves "(+N lines omitted)" on the item text, so only the prefix is fixed.
    expect(a.sections[1]!.items[0]!.text).toMatch(/^item 0/);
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
