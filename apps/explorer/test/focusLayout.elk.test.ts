import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import ELK from 'elkjs/lib/elk.bundled.js';
import { parseDocument, neighborhood } from '@flowerd/core/browser';
import { buildFocusGraph, applyFocusLayout } from '../app/utils/focusLayout';

const pagila = parseDocument(JSON.parse(readFileSync(new URL('../../../packages/core/fixtures/pagila.json', import.meta.url), 'utf8')));
const base = { cap: 40, hidden: new Set<string>(), includeAudit: true, collapseJunctions: false, includeViews: false };

/** Lays out `focus` at depth 1, then at depth 2 seeded from the depth-1 positions, and counts backwards FK edges. */
async function seededBackwards(focus: string, foldPartitions: boolean): Promise<{ backwards: number; total: number }> {
  const elk = new ELK();
  const run = async (depth: 1 | 2, previous?: Map<string, { x: number; y: number }>) => {
    const nb = neighborhood(pagila, focus, { ...base, depth, foldPartitions });
    const { graph, meta } = buildFocusGraph(pagila, nb, { folded: new Set(nb.tables), ...(previous ? { previous } : {}) });
    return applyFocusLayout(await elk.layout(graph), meta);
  };
  const d1 = await run(1);
  const d2 = await run(2, new Map(d1.nodes.map((n) => [n.id, { x: n.x, y: n.y }])));
  const pos = new Map(d2.nodes.map((n) => [n.id, n]));
  let backwards = 0, total = 0;
  for (const e of d2.edges) {
    if (e.meta.kind !== 'fk' || e.meta.selfLoop) continue;
    total++;
    const parent = pos.get(e.meta.to)!, child = pos.get(e.meta.from)!;
    if (parent.x + parent.width > child.x) backwards++;
  }
  return { backwards, total };
}

describe('focus layout with real ELK', () => {
  // Real ELK in node can stall on some hosts; run it with FLOWERD_ELK_TESTS=1.
  it.runIf(process.env.FLOWERD_ELK_TESTS === '1')('a seeded depth 1 -> 2 re-layout keeps every referenced table left of its referencing table (spec 8.2)', async () => {
    const counts: Record<string, { backwards: number; total: number }> = {};
    // Folded is what the explorer shows; unfolded keeps the seven payment partitions and is the harder case.
    for (const fold of [true, false]) for (const focus of ['public.address', 'public.inventory', 'public.customer', 'public.film']) {
      counts[`${focus}${fold ? '' : ' (partitions unfolded)'}`] = await seededBackwards(focus, fold);
    }
    console.log('seeded d1->d2 backwards FK edges', JSON.stringify(counts));
    for (const c of Object.values(counts)) { expect(c.total).toBeGreaterThan(0); expect(c.backwards).toBe(0); }
  }, 120_000);
  it.runIf(process.env.FLOWERD_ELK_TESTS === '1')('a hub scene over WIDE_SCENE tables spreads over several columns, parents still left of children', async () => {
    const syn = parseDocument(JSON.parse(readFileSync(new URL('../../../packages/core/fixtures/synthetic-500.json', import.meta.url), 'utf8')));
    const nb = neighborhood(syn, 'core.tenants', { ...base, depth: 1 });
    const { graph, meta } = buildFocusGraph(syn, nb, { folded: new Set(nb.tables) });
    const s = applyFocusLayout(await new ELK().layout(graph), meta);
    const pos = new Map(s.nodes.map((n) => [n.id, n]));
    let backwards = 0;
    for (const e of s.edges) { if (e.meta.kind !== 'fk' || e.meta.selfLoop) continue; const p = pos.get(e.meta.to)!, c = pos.get(e.meta.from)!; if (p.x + p.width > c.x) backwards++; }
    console.log('hub core.tenants d1 bounds', Math.round(s.bounds.width), 'x', Math.round(s.bounds.height));
    expect(backwards).toBe(0);
    expect(s.bounds.height / s.bounds.width).toBeLessThan(3); // was about 7.4 with one tall layer
  }, 120_000);
});
