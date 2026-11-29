import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument } from '../src/index.ts';
import { finalize, singular } from '../src/context/budget.ts';
import { provenance, provenanceLine } from '../src/context/provenance.ts';
import { explorerLink } from '../src/context/links.ts';
import { renderText, renderMarkdown, renderJson, render } from '../src/context/render.ts';
import { fmtCount, fmtBytes } from '../src/context/format.ts';
import { ContextError, type Draft } from '../src/context/types.ts';

const tiny = parseDocument(JSON.parse(readFileSync(new URL('../fixtures/tiny.json', import.meta.url), 'utf8')));
const NOW = '2026-10-20T00:00:00Z';

function draft(n: number): Draft {
  const items = Array.from({ length: n }, (_, i) => ({ text: `item ${i}`, detail: [`detail ${i}a`, `detail ${i}b`] }));
  return {
    kind: 'overview', args: {}, explorerUrl: '?view=map', fullQuery: 'relvis context overview',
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
  it('rejects a clock that is not an ISO instant', () => {
    expect(() => provenance(tiny, 'yesterday')).toThrow(ContextError);
    expect(() => provenance(tiny, 'yesterday')).toThrow('invalid now "yesterday": expected an ISO instant');
  });
});

describe('format', () => {
  it('singular turns a section noun into the noun for one omission', () => {
    expect(['matches', 'indexes', 'junction tables', 'alternative paths', 'implied relationships', 'direct relations', 'tables 2 hops away', 'findings', 'clusters'].map(singular))
      .toEqual(['match', 'index', 'junction table', 'alternative path', 'implied relationship', 'direct relation', 'table 2 hops away', 'finding', 'cluster']);
  });
  it('fmtCount picks the unit after rounding', () => {
    expect([null, undefined, 0, 999, 1000, 1234, 999950, 999999, 1e6, 1234567, 2.5e9].map(fmtCount)).toEqual(['?', '?', '0', '999', '1k', '1.2k', '1M', '1M', '1M', '1.2M', '2.5G']);
  });
  it('fmtBytes uses the largest whole unit', () => {
    expect([null, 0, 512, 1023, 1024, 8192, 1.5 * 1024 ** 3, 2 ** 50].map(fmtBytes)).toEqual(['?', '0 B', '512 B', '1023 B', '1 KB', '8 KB', '1.5 GB', '1024 TB']);
  });
});

describe('render', () => {
  const a = finalize(draft(2), tiny, { now: NOW, budget: 10_000 });
  it('renderJson round-trips the answer and ends with a newline', () => {
    expect(JSON.parse(renderJson(a))).toEqual(a);
    expect(renderJson(a).endsWith('\n')).toBe(true);
  });
  it('render dispatches on the format', () => {
    expect(render(a, 'json')).toBe(renderJson(a));
    expect(render(a, 'text')).toBe(renderText(a));
    expect(render(a, 'md')).toBe(renderMarkdown(a));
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
    const trimmed = finalize(draft(20), tiny, { now: NOW, budget: full.tokens - 1 });
    expect(trimmed.sections[1]!.items).toHaveLength(20);
    const strippedItems = trimmed.sections[1]!.items.filter((i) => !i.detail).length;
    expect(strippedItems).toBeGreaterThan(0);
    expect(trimmed.omitted.map((x) => x.what)).toEqual([`${2 * strippedItems} detail lines for betas`]);

    // One token under the size with every Beta detail line stripped, so stripping alone cannot meet the budget and
    // items have to go as well, whatever the length of the command name in the footer.
    const bare = draft(20);
    bare.sections[1]!.items = bare.sections[1]!.items.map((i) => ({ text: `${i.text} …` }));
    const budget = finalize(bare, tiny, { now: NOW, budget: 10_000 }).tokens - 1;
    const a = finalize(draft(20), tiny, { now: NOW, budget });
    expect(a.tokens).toBeLessThanOrEqual(budget);
    expect(a.sections[1]!.items.every((i) => !i.detail)).toBe(true);
    const k = a.sections[1]!.items.length;
    expect(k).toBeLessThan(20);
    // A stripped detail block leaves a mark on the item text; under it the kept items are a prefix.
    expect(a.sections[1]!.items.map((i) => i.text.replace(/ …$/, ''))).toEqual(Array.from({ length: k }, (_, i) => `item ${i}`));
    expect(a.sections[1]!.items[0]!.text).toBe('item 0 …');
    const query = `relvis context overview --budget ${Math.ceil(full.tokens / 100) * 100}`;
    // The detail lines of the items that went are covered by the item count; only the kept items' lines are reported.
    expect(a.omitted).toEqual([{ what: `${20 - k} more betas`, query }, { what: `${2 * k} detail lines for betas`, query }]);
    expect(a.sections[1]!.dropped).toBe(20 - k);
  });
  it('names a budget in the omitted footer that returns the whole answer', () => {
    const full = finalize(draft(20), tiny, { now: NOW, budget: 10_000 });
    const cut = finalize(draft(20), tiny, { now: NOW, budget: 60 });
    const hinted = Number(/ --budget (\d+)$/.exec(cut.omitted[0]!.query)![1]);
    expect(hinted % 100).toBe(0);
    expect(hinted).toBeGreaterThanOrEqual(full.tokens);
    expect(hinted - full.tokens).toBeLessThan(100);
    const again = finalize(draft(20), tiny, { now: NOW, budget: hinted });
    expect(again.omitted).toEqual([]);
    expect(again.sections).toEqual(full.sections);
  });
  it('says how many items an emptied section lost, and "(none)" only for a section that had none', () => {
    const d: Draft = { ...draft(4), sections: [...draft(4).sections, { id: 'c', title: 'Gamma', items: [], noun: 'gammas' }] };
    const full = finalize(d, tiny, { now: NOW, budget: 10_000 });
    expect(full.sections.every((x) => x.dropped === undefined)).toBe(true);
    expect(renderText(full)).toContain('Gamma\n- (none)\n');

    const a = finalize(d, tiny, { now: NOW, budget: 1 });
    expect(a.sections.map((x) => [x.id, x.items.length, x.dropped])).toEqual([['a', 1, 1], ['b', 0, 4], ['c', 0, undefined]]);
    expect(renderText(a)).toContain('Beta\n- (4 omitted)\n');
    expect(renderText(a)).toContain('Gamma\n- (none)\n');
    expect(renderMarkdown(a)).toContain('## Beta\n\n- (4 omitted)\n');
    expect(renderMarkdown(a)).toContain('## Gamma\n\n- (none)\n');
    // A section that keeps some items does not get the line; the footer already says what it lost.
    expect(renderText(a)).toContain('Alpha\n- item 0\n    detail 0a\n    detail 0b\n\n');
    expect(a.omitted.map((x) => x.what)).toEqual(['1 more alpha', '4 more betas']);
  });
  it('marks an item whose detail was stripped and counts the lines in the footer', () => {
    const one: Draft = { ...draft(0), sections: [{ id: 'a', title: 'Alpha', items: [{ text: 'item', detail: ['x'.repeat(200)] }], noun: 'alphas' }], truncation: [{ section: 'a', drop: 'detail' }] };
    const a = finalize(one, tiny, { now: NOW, budget: 1 });
    expect(a.sections[0]!.items[0]).toEqual({ text: 'item …' });
    expect(a.omitted.map((x) => x.what)).toEqual(['1 detail line for alphas']);
  });
  it('undoes a detail step that would cost more in the footer than it saves', () => {
    for (const detail of [['y'], ['a detail line long enough to be worth dropping']]) {
      const one: Draft = { ...draft(0), sections: [{ id: 'a', title: 'Alpha', items: [{ text: 'item', detail }], noun: 'alphas' }], truncation: [{ section: 'a', drop: 'detail' }] };
      const full = finalize(one, tiny, { now: NOW, budget: 10_000 });
      expect(finalize(one, tiny, { now: NOW, budget: full.tokens - 1 })).toEqual(full);
    }
  });
  it('undoes an items step that would cost more to report than it saves, and carries on with the next step', () => {
    const d: Draft = {
      ...draft(0),
      sections: [{ id: 'a', title: 'Alpha', items: [{ text: 'x' }], noun: 'alphas' }, { id: 'b', title: 'Beta', items: Array.from({ length: 30 }, (_, i) => ({ text: `a long enough item ${i}` })), noun: 'betas' }],
      truncation: [{ section: 'a', drop: 'items' }, { section: 'b', drop: 'items' }],
    };
    const full = finalize(d, tiny, { now: NOW, budget: 10_000 });
    const a = finalize(d, tiny, { now: NOW, budget: 1 });
    expect(a.sections[0]).toEqual(full.sections[0]);
    expect(a.sections[0]!.dropped).toBeUndefined();
    expect(a.sections[1]).toMatchObject({ items: [], dropped: 30 });
    expect(a.omitted.map((x) => x.what)).toEqual(['30 more betas']);
  });
  it('never returns more than the untruncated answer, at any budget', () => {
    for (const n of [1, 2, 3, 20]) {
      const full = finalize(draft(n), tiny, { now: NOW, budget: 10_000 });
      for (let budget = 1; budget <= full.tokens; budget++) {
        const a = finalize(draft(n), tiny, { now: NOW, budget });
        expect(a.tokens, `draft(${n}) at budget ${budget}`).toBeLessThanOrEqual(full.tokens);
        if (budget === full.tokens) expect(a).toEqual(full);
      }
    }
  });
  it('reports an answer that only lost detail lines, with a budget that returns them', () => {
    const full = finalize(draft(20), tiny, { now: NOW, budget: 10_000 });
    const cut = finalize(draft(20), tiny, { now: NOW, budget: full.tokens - 1 });
    expect(cut.sections.map((x) => x.items.length)).toEqual([2, 20]);
    expect(cut.sections.every((x) => x.dropped === undefined)).toBe(true);
    expect(cut.tokens).toBeLessThan(full.tokens);
    expect(cut.omitted).toHaveLength(1);
    expect(cut.omitted[0]!.what).toMatch(/^\d+ detail lines for betas$/);
    expect(renderText(cut)).toMatch(/\nOmitted: \d+ detail lines for betas → relvis context overview --budget \d+00\n/);
    const hinted = Number(/ --budget (\d+)$/.exec(cut.omitted[0]!.query)![1]);
    expect(finalize(draft(20), tiny, { now: NOW, budget: hinted })).toEqual(full);
  });
  it('prints the footer query once, after everything it covers', () => {
    const a = finalize(draft(20), tiny, { now: NOW, budget: 1 });
    const query = a.omitted[0]!.query;
    expect(a.omitted).toEqual([{ what: '1 more alpha', query }, { what: '20 more betas', query }]);
    expect(renderText(a)).toContain(`\nOmitted: 1 more alpha; 20 more betas → ${query}\nExplorer: ?view=map\n`);
    // Markdown keeps a blank line between the two footer lines, or a renderer joins them into one paragraph.
    expect(renderMarkdown(a)).toContain(`\n**Omitted:** 1 more alpha; 20 more betas → ${query}\n\nExplorer: [open this view](?view=map)\n`);
    // An answer assembled elsewhere may carry more than one query; each is still printed once.
    const mixed = { ...a, omitted: [{ what: 'p', query: 'q1' }, { what: 'r', query: 'q2' }, { what: 's', query: 'q1' }] };
    expect(renderText(mixed)).toContain('\nOmitted: p; s → q1; r → q2\n');
  });
  it('throws when a truncation step names an unknown section', () => {
    const bad: Draft = { ...draft(3), truncation: [{ section: 'nope', drop: 'items' }] };
    expect(() => finalize(bad, tiny, { now: NOW, budget: 1 })).toThrow('truncation step names unknown section "nope"');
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
    const stale = finalize(draft(1), tiny, { now: '2026-12-01T00:00:00Z', budget: 1000 });
    expect(renderText(stale)).toMatch(/^tiny · .*\nwarning: this document is 46 days old/);
    // In Markdown the two italic lines are separate paragraphs, or a renderer joins them into one.
    expect(renderMarkdown(stale)).toMatch(/^# overview — tiny\n\n_tiny · [^\n]*_\n\n_warning: this document is 46 days old; re-extract for current structure_\n\n## Alpha\n/);
    expect(renderMarkdown(finalize(draft(1), tiny, { now: NOW, budget: 1000 }))).toMatch(/^# overview — tiny\n\n_tiny · [^\n]*_\n\n## Alpha\n/);
  });
});
