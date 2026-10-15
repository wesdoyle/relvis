import { describe, it, expect } from 'vitest';
import { makeCatalog } from './helpers/catalog.ts';
import { deriveRelationships } from '../src/analyze/relationships.ts';
import { buildFkGraph } from '../src/analyze/graph.ts';
import { computeImportance } from '../src/analyze/importance.ts';

const c = makeCatalog({ tables: { 'p.u': { columns: ['id'], pk: ['id'], rows: 1000 }, 'p.t': { columns: ['id', 'u_id', 'created_by?'], pk: ['id'], rows: null }, 'p.iso': { columns: ['id'], pk: ['id'] } },
  fks: [['p.t.u_id', 'p.u.id', 'f1'], ['p.t.created_by', 'p.u.id', 'f2']] });
const rels = deriveRelationships(c, {});

describe('buildFkGraph', () => {
  it('merges parallel FKs into one weighted edge and keeps isolated nodes', () => {
    const g = buildFkGraph(c.tables.map((t) => t.id), rels);
    expect(g.order).toBe(3); expect(g.size).toBe(1);
    expect(g.getEdgeAttribute(g.edge('p.t', 'p.u')!, 'weight')).toBe(2);
  });
  it('can drop audit edges', () => {
    const g = buildFkGraph(c.tables.map((t) => t.id), rels, { excludeAudit: true });
    expect(g.getEdgeAttribute(g.edge('p.t', 'p.u')!, 'weight')).toBe(1);
  });
});
describe('computeImportance', () => {
  it('ranks by degree then rows, never negative', () => {
    const imp = computeImportance(c, rels);
    expect(imp['p.u']!).toBeGreaterThan(imp['p.t']!);
    expect(imp['p.t']!).toBeGreaterThan(imp['p.iso']!);
    expect(imp['p.iso']).toBe(0);
  });
});
