import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument, type SchemaDocument } from '@flowerd/core/browser';
import { mapCounts, focusCounts, hiddenNearby } from '../app/utils/statusCounts';

const load = (f: string) => parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), `../../packages/core/fixtures/${f}`), 'utf8')));
const pagila: SchemaDocument = load('pagila.json');
const tiny: SchemaDocument = load('tiny.json');

describe('mapCounts', () => {
  it('counts drawn tiles on the map: partitions folded into their root, views included', () => {
    const c = mapCounts(pagila, new Set(), true);
    expect(c.tables).toBe(23); // 14 tables + 1 partitioned root + 7 views + 1 materialized view
    expect(c.hidden).toBe(0);
  });
  it('counts relationships between drawn tiles once per folded endpoint pair and columns', () => {
    const all = mapCounts(pagila, new Set(), true);
    // 18 foreign keys between plain tables, plus payment's three (customer, rental, staff), which pagila declares on
    // each of its 55 partitions: folded into the payment tile they count once each.
    const direct = pagila.analysis.relationships.filter((r) => !pagila.catalog.tables.find((t) => t.id === r.from)?.partitionOf).length;
    expect(direct).toBe(18);
    expect(all.edges).toBe(21);
  });
  it('leaves hidden tiles and their relationships out and reports how many tiles are hidden', () => {
    const c = mapCounts(pagila, new Set(['public.film', 'public.payment_p2022_01']), true);
    expect(c.tables).toBe(22); // a hidden partition is not a tile
    expect(c.hidden).toBe(1);
    expect(c.edges).toBeLessThan(mapCounts(pagila, new Set(), true).edges);
  });
  it('drops audit relationships when audit edges are off', () => {
    const on = mapCounts(tiny, new Set(), true), off = mapCounts(tiny, new Set(), false);
    expect(off.edges).toBe(on.edges - tiny.analysis.relationships.filter((r) => r.audit).length);
  });
});

describe('focusCounts', () => {
  it('counts the tables and relationship edges drawn in the scene', () => {
    const scene = { nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [{ meta: { kind: 'fk' } }, { meta: { kind: 'junction' } }, { meta: { kind: 'view' } }, { meta: { kind: 'partition' } }] };
    expect(focusCounts(scene as never, 2)).toEqual({ tables: 3, edges: 2, hidden: 2 });
  });
  const o = { cap: 40, includeAudit: true, collapseJunctions: false, includeViews: false };
  it('hiddenNearby counts hidden tables the neighbourhood would otherwise include', () => {
    expect(hiddenNearby(tiny, 'app.users', 1, new Set(['app.teams', 'app.nowhere']), o)).toBe(1);
    expect(hiddenNearby(tiny, 'app.users', 1, new Set(), o)).toBe(0);
  });
  it('hiddenNearby uses the view\'s cap: a hidden table beyond the cap is not counted', () => {
    const hidden = new Set(['app.teams', 'app.profiles', 'app.tasks', 'app.memberships']);
    const all = hiddenNearby(tiny, 'app.users', 1, hidden, o);
    expect(all).toBeGreaterThan(1);
    expect(hiddenNearby(tiny, 'app.users', 1, hidden, { ...o, cap: 2 })).toBe(1);
  });
});
