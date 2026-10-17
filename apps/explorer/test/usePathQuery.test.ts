import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument } from '@flowerd/core';
import { computePaths } from '../app/composables/usePathQuery';
const load = (f: string) => parseDocument(JSON.parse(readFileSync(new URL(`../../../packages/core/fixtures/${f}`, import.meta.url), 'utf8')));
const doc = load('tiny.json');
const pagila = load('pagila.json');
describe('computePaths', () => {
  it('returns chosen path tables and edges', () => {
    const r = computePaths(doc, ['app.users', 'app.projects'], 1, true);
    expect(r.paths.length).toBe(3); expect(r.chosen?.length).toBe(2);
    expect(r.pathTables.has('app.users')).toBe(true); expect(r.pathTables.has('app.projects')).toBe(true);
    expect(r.pathEdges.size).toBe(2);
  });
  it('clamps pi', () => { expect(computePaths(doc, ['app.users', 'app.projects'], 99, true).chosen).toEqual(computePaths(doc, ['app.users', 'app.projects'], 2, true).chosen); });
  it('excludes audit edges unless asked', () => {
    expect(computePaths(doc, ['app.users', 'app.projects'], 0, false).paths.length).toBe(1);
    expect(computePaths(doc, ['app.users', 'app.projects'], 0, false).pathEdges.size).toBe(2);
  });
  it('null when no path', () => { expect(computePaths(doc, null, 0, true).chosen).toBeNull(); });
  it('reports paths through partition roots, never individual partitions, without duplicates', () => {
    const r = computePaths(pagila, ['public.customer', 'public.staff'], 0, true);
    const tables = r.paths.flatMap((p) => p.flatMap((x) => [x.from, x.to]));
    expect(tables.some((t) => t.startsWith('public.payment_p'))).toBe(false);
    expect(tables).toContain('public.payment');
    const keys = r.paths.map((p) => JSON.stringify(p.map((x) => [x.from, x.fromColumns, x.to, x.toColumns])));
    expect(new Set(keys).size).toBe(keys.length);
  });
  it('folds partition endpoints to their root', () => {
    const r = computePaths(pagila, ['public.payment_p2022_01', 'public.customer'], 0, true);
    expect(r.endpoints).toEqual(['public.payment', 'public.customer']);
    expect(r.chosen?.length).toBe(1);
  });
  it('reports when both ends are partitions of the same table, instead of searching', () => {
    const r = computePaths(pagila, ['public.payment_p2022_01', 'public.payment_p2022_02'], 0, true);
    expect(r.samePartition).toBe(true); expect(r.paths).toEqual([]);
    expect(computePaths(pagila, ['public.payment_p2022_01', 'public.customer'], 0, true).samePartition).toBe(false);
  });
  it('with junctions collapsed, a hop pair through a junction table also lights the synthetic junction edge', () => {
    const r = computePaths(doc, ['app.users', 'app.teams'], 0, false, { collapseJunctions: true });
    expect(r.chosen?.map((x) => x.from)).toEqual(['app.memberships', 'app.memberships']);
    expect(r.pathEdges.has('junction:app.memberships')).toBe(true);
    expect(computePaths(doc, ['app.users', 'app.teams'], 0, false).pathEdges.has('junction:app.memberships')).toBe(false);
  });
});
