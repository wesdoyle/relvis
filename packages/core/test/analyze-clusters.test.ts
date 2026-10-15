import { describe, it, expect } from 'vitest';
import { makeCatalog } from './helpers/catalog.ts';
import { deriveRelationships } from '../src/analyze/relationships.ts';
import { findHubs } from '../src/analyze/hubs.ts';
import { findClusters, clusterEdges, commonPrefix } from '../src/analyze/clusters.ts';

function chainSchema(prefixes: string[], perGroup: number, hubCount: number) {
  const tables: Record<string, { columns: string[]; pk: string[] }> = {}; const fks: Array<[string, string]> = [];
  for (const p of prefixes) for (let i = 0; i < perGroup; i++) {
    tables[`s.${p}_${i}`] = { columns: ['id', 'prev_id?', 'hub_id?'], pk: ['id'] };
    if (i > 0) fks.push([`s.${p}_${i}.prev_id`, `s.${p}_${i - 1}.id`]);
  }
  for (let h = 0; h < hubCount; h++) { tables[`s.hub${h}`] = { columns: ['id'], pk: ['id'] }; for (const t of Object.keys(tables)) if (!t.startsWith('s.hub')) fks.push([`${t}.hub_id`, `s.hub${h}.id`]); }
  return makeCatalog({ tables, fks });
}

describe('findClusters', () => {
  it('small schema: one cluster per Postgres schema', () => {
    const c = makeCatalog({ tables: { 'a.x': { columns: ['id'], pk: ['id'] }, 'a.y': { columns: ['id'], pk: ['id'] }, 'b.z': { columns: ['id'], pk: ['id'] } } });
    const { clusters, tableCluster } = findClusters(c, [], [], {});
    expect(clusters.map((k) => k.id)).toEqual(['a', 'b']);
    expect(tableCluster['b.z']).toBe('b');
  });
  it('large schema: communities follow FK structure, hubs attach to their best cluster, names come from prefixes', () => {
    const c = chainSchema(['order', 'invoice', 'ship'], 12, 1);
    const rels = deriveRelationships(c, {});
    const hubs = findHubs(rels, c.tables.map((t) => t.id), {});
    expect(hubs.map((h) => h.table)).toEqual(['s.hub0']);
    const { clusters, tableCluster } = findClusters(c, rels, hubs, {});
    expect(clusters.map((k) => k.name).sort()).toEqual(['invoice', 'order', 'ship']);
    expect(new Set(Object.values(tableCluster)).size).toBe(3);
    expect(tableCluster['s.hub0']).toBeDefined();
    expect(Object.keys(tableCluster)).toHaveLength(37);
  });
  it('is deterministic across runs', () => {
    const c = chainSchema(['a', 'b', 'c'], 12, 2);
    const rels = deriveRelationships(c, {});
    const hubs = findHubs(rels, c.tables.map((t) => t.id), {});
    expect(findClusters(c, rels, hubs, {})).toEqual(findClusters(c, rels, hubs, {}));
  });
  it('still clusters when every table is a hub (Review Focus 4)', () => {
    const c = chainSchema(['a'], 30, 0);
    const rels = deriveRelationships(c, {});
    const hubs = c.tables.map((t) => ({ table: t.id, inbound: 1 }));
    const { clusters } = findClusters(c, rels, hubs, {});
    expect(clusters.length).toBeGreaterThan(0);
    expect(clusters.flatMap((k) => k.tables)).toHaveLength(30);
  });
  it('isolated tables go to an unlinked cluster', () => {
    const c = chainSchema(['a', 'b'], 13, 0);
    c.tables.push({ id: 's.lonely', schema: 's', name: 'lonely', kind: 'table', comment: null, rowEstimate: null, sizeBytes: null, partitionOf: null, partitionBound: null, inherits: [] });
    const { clusters, tableCluster } = findClusters(c, deriveRelationships(c, {}), [], {});
    expect(clusters.find((k) => k.id === tableCluster['s.lonely'])?.name).toBe('unlinked');
  });
});

describe('clusterEdges', () => {
  it('counts FKs between clusters, splitting audit', () => {
    const rels = [
      { id: '1', from: 'a.x', fromColumns: [], to: 'b.y', toColumns: [], fromCardinality: 'many' as const, fromOptional: false, audit: false },
      { id: '2', from: 'a.x', fromColumns: [], to: 'b.y', toColumns: [], fromCardinality: 'many' as const, fromOptional: false, audit: true },
      { id: '3', from: 'a.x', fromColumns: [], to: 'a.z', toColumns: [], fromCardinality: 'many' as const, fromOptional: false, audit: false },
    ];
    expect(clusterEdges(rels, { 'a.x': 'a', 'a.z': 'a', 'b.y': 'b' })).toEqual([{ from: 'a', to: 'b', count: 2, auditCount: 1 }]);
  });
});

describe('commonPrefix', () => {
  it('finds a prefix shared by 60%', () => { expect(commonPrefix(['order_item', 'order_line', 'order_note', 'invoice', 'ship'])).toBe('order'); });
  it('returns null when no prefix dominates', () => { expect(commonPrefix(['a_b', 'c_d', 'e_f'])).toBeNull(); });
});
