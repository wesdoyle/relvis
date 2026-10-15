import { describe, it, expect } from 'vitest';
import { syntheticCatalog } from '../src/fixtures/synthetic.ts';
import { analyze, CatalogSchema } from '../src/index.ts';

describe('syntheticCatalog', () => {
  it('is valid, deterministic, and has the stress properties', () => {
    const a = syntheticCatalog({ tables: 500, schemas: 6, seed: 7 });
    const b = syntheticCatalog({ tables: 500, schemas: 6, seed: 7 });
    expect(a).toEqual(b);
    expect(CatalogSchema.parse(a).tables).toHaveLength(500);
    const fks = a.constraints.filter((k) => k.kind === 'foreign').length;
    expect(fks).toBeGreaterThan(1200); expect(fks).toBeLessThan(2000);
    const an = analyze(a);
    expect(an.hubs.length).toBeGreaterThanOrEqual(4);
    expect(an.junctions.length).toBeGreaterThan(30);
    expect(an.clusters.length).toBeGreaterThan(10);
    expect(an.relationships.filter((r) => r.audit).length).toBeGreaterThan(100);
  });
});
