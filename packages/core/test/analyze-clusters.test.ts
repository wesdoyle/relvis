import { readFileSync } from 'node:fs';
import { extractDump, analyze, compareStrings, partitionRoots } from '../src/index.ts';
import { describe, it, expect } from 'vitest';
import { makeCatalog } from './helpers/catalog.ts';
import { syntheticCatalog } from '../src/fixtures/synthetic.ts';
import { deriveRelationships } from '../src/analyze/relationships.ts';
import { findHubs } from '../src/analyze/hubs.ts';
import { findClusters, clusterEdges, commonPrefix, clusterName, uniqueClusterName } from '../src/analyze/clusters.ts';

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
  it('large schema: communities follow FK structure, hubs attach to their best cluster and name it, other names come from prefixes', () => {
    const c = chainSchema(['order', 'invoice', 'ship'], 12, 1);
    const rels = deriveRelationships(c, {});
    const hubs = findHubs(rels, c.tables.map((t) => t.id), {});
    expect(hubs.map((h) => h.table)).toEqual(['s.hub0']);
    const { clusters, tableCluster } = findClusters(c, rels, hubs, {});
    // The cluster the hub joins (the invoice chain) is named after the hub; the others by their prefix.
    expect(clusters.map((k) => k.name).sort()).toEqual(['hub0', 'order', 'ship']);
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

describe('findClusters attachment and resolution', () => {
  it('hub-only and audit-only tables join the best cluster, not unlinked', () => {
    const c = chainSchema(['a', 'b'], 13, 1);
    c.tables.push(
      { id: 's.users', schema: 's', name: 'users', kind: 'table', comment: null, rowEstimate: null, sizeBytes: null, partitionOf: null, partitionBound: null, inherits: [] },
      { id: 's.hub_only', schema: 's', name: 'hub_only', kind: 'table', comment: null, rowEstimate: null, sizeBytes: null, partitionOf: null, partitionBound: null, inherits: [] },
      { id: 's.audit_only', schema: 's', name: 'audit_only', kind: 'table', comment: null, rowEstimate: null, sizeBytes: null, partitionOf: null, partitionBound: null, inherits: [] },
    );
    const fk = (table: string, col: string, to: string, name: string) => ({ id: `${table}.${name}`, table, kind: 'foreign' as const, name, columns: [col], references: { table: to, columns: ['id'], onDelete: 'no action' as const, onUpdate: 'no action' as const, match: 'simple' as const, deferrable: false, initiallyDeferred: false }, definition: null });
    c.constraints.push(fk('s.hub_only', 'hub_id', 's.hub0', 'ho_fk'), fk('s.audit_only', 'created_by', 's.users', 'ao_fk'), fk('s.users', 'prev_id', 's.a_0', 'u_fk'));
    const rels = deriveRelationships(c, {});
    const hubs = [{ table: 's.hub0', inbound: 27 }];
    const { clusters, tableCluster } = findClusters(c, rels, hubs, {});
    const nameOf = (id: string) => clusters.find((k) => k.id === tableCluster[id])?.name;
    expect(nameOf('s.hub_only')).not.toBe('unlinked');
    expect(tableCluster['s.hub_only']).toBe(tableCluster['s.hub0']);
    expect(nameOf('s.audit_only')).not.toBe('unlinked');
    expect(tableCluster['s.audit_only']).toBe(tableCluster['s.users']);
  });
  it('three near-cliques joined by single bridges give three clusters', () => {
    const tables: Record<string, { columns: string[]; pk: string[] }> = {}; const fks: Array<[string, string, string?]> = [];
    const groups = ['x', 'y', 'z'].map((p) => Array.from({ length: 6 }, (_, i) => `s.${p}${i}`));
    for (const g of groups) {
      for (const t of g) tables[t] = { columns: ['id', ...g.map((o) => `r_${o.slice(2)}?`)], pk: ['id'] };
      for (const a of g) for (const b of g) if (a < b) fks.push([`${b}.r_${a.slice(2)}`, `${a}.id`, `${b.slice(2)}_${a.slice(2)}`]);
    }
    for (let i = 0; i < 3; i++) { const from = groups[i]![0]!; const to = groups[(i + 1) % 3]![1]!; tables[from]!.columns.push(`bridge?`); fks.push([`${from}.bridge`, `${to}.id`, `bridge${i}`]); }
    for (let i = 0; i < 8; i++) tables[`s.pad${i}`] = { columns: ['id'], pk: ['id'] };
    const c = makeCatalog({ tables, fks });
    const { clusters, tableCluster } = findClusters(c, deriveRelationships(c, {}), [], {});
    for (const g of groups) expect(new Set(g.map((t) => tableCluster[t])).size).toBe(1);
    expect(new Set(groups.map((g) => tableCluster[g[0]!])).size).toBe(3);
    expect(clusters.filter((k) => k.name !== 'unlinked')).toHaveLength(3);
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

describe('clusterName', () => {
  it('names a cluster after its hub before any prefix or token rule', () => {
    expect(clusterName(['order_item', 'order_line', 'order_note', 'tenants'], 'order_item', 'tenants')).toBe('tenants');
    expect(clusterName(['a', 'b'], 'a', 'accounts_2')).toBe('accounts');
  });
  it('synthetic-500: the hub clusters are named after their hubs', () => {
    const doc = JSON.parse(readFileSync(new URL('../fixtures/synthetic-500.json', import.meta.url), 'utf8')) as { analysis: { clusters: Array<{ id: string }>; tableCluster: Record<string, string> } };
    const ids = doc.analysis.clusters.map((c) => c.id);
    expect(ids).toContain('core:tenants'); expect(ids).toContain('core:users');
    expect(doc.analysis.tableCluster['core.tenants']).toBe('core:tenants');
  });
  it('synthetic-500: a cluster whose name repeats one in the same schema gets its top member in brackets; ids keep the -2 form', () => {
    const { clusters } = analyze(syntheticCatalog({ tables: 500, schemas: 6, seed: 7 }));
    const seen = new Map<string, string>();
    for (const c of clusters) { const key = `${c.schema}|${c.name}`; expect(seen.get(key), `${c.id} repeats ${seen.get(key)}`).toBeUndefined(); seen.set(key, c.id); }
    const first = clusters.find((c) => c.id === 'crm:invoice')!; const second = clusters.find((c) => c.id === 'crm:invoice-2')!;
    expect(first.name).toBe('invoice');
    expect(second.name).toMatch(/^invoice \((.+)\)$/);
    const member = /^invoice \((.+)\)$/.exec(second.name)![1]!;
    expect(second.tables).toContain(`crm.${member}`);
    expect(first.tables).not.toContain(`crm.${member}`);
    // The same name in different schemas is left alone.
    expect(clusters.filter((c) => c.name === 'invoice').map((c) => c.schema).length).toBeGreaterThan(1);
  });
  it('uniqueClusterName: a member name when one gives a free label, else a numeric suffix', () => {
    expect(uniqueClusterName('invoice', ['invoice', 'invoice_note_7'], new Set())).toBe('invoice');
    expect(uniqueClusterName('invoice', ['invoice', 'invoice_note_7'], new Set(['invoice']))).toBe('invoice (invoice_note_7)');
    // The only member carries the shared name, or every member label is taken: numbered.
    expect(uniqueClusterName('invoice', ['invoice'], new Set(['invoice']))).toBe('invoice (2)');
    expect(uniqueClusterName('invoice', ['invoice_note_7'], new Set(['invoice', 'invoice (invoice_note_7)']))).toBe('invoice (2)');
    expect(uniqueClusterName('invoice', [], new Set(['invoice', 'invoice (2)']))).toBe('invoice (3)');
  });
  it('uses the 60% common prefix first', () => { expect(clusterName(['order_item', 'order_line', 'order_note', 'invoice', 'ship'], 'invoice')).toBe('order'); });
  it('else the most frequent leading name token when at least 40% of members share it', () => {
    expect(clusterName(['campaign_note_37', 'campaign_item_2', 'device_x', 'order_y', 'report_z'], 'device_x')).toBe('campaign');
  });
  it('a leading token counts whole names too (a member named just the token)', () => {
    expect(clusterName(['campaign', 'campaign_note_3', 'device_x', 'order_y', 'report_z'], 'device_x')).toBe('campaign');
  });
  it('else the highest-degree member, without a trailing numeric suffix', () => {
    expect(clusterName(['campaign_note_37', 'device_x', 'order_y', 'report_z', 'ticket_a'], 'campaign_note_37')).toBe('campaign_note');
    expect(clusterName(['a_1', 'b_2', 'c_3'], 'invoice_78')).toBe('invoice');
  });
  it('strips numeric suffixes from a prefix name too, but never to nothing', () => {
    expect(clusterName(['order_3_a', 'order_3_b', 'order_3_c'], 'order_3_a')).toBe('order');
    expect(clusterName(['x'], '2024')).toBe('2024');
  });
});

describe('findClusters on Pagila: partitions and views', () => {
  const pagila = readFileSync(new URL('../fixtures/pagila-schema.sql', import.meta.url), 'utf8');
  it('partitions do not count towards the 25-table threshold: Pagila public is one schema cluster', async () => {
    const catalog = await extractDump(pagila);
    const a = analyze(catalog);
    const publicIds = catalog.tables.filter((t) => t.schema === 'public').map((t) => t.id).sort(compareStrings);
    expect(publicIds.length).toBeGreaterThan(25);
    expect(catalog.tables.filter((t) => t.schema === 'public' && t.kind !== 'partition').length).toBeLessThanOrEqual(25);
    expect(a.clusters.map((k) => k.id)).toEqual(['public']);
    expect(a.clusters[0]!.tables).toEqual(publicIds);
  });
  it('large schema: partitions fold into their parent cluster and are not named or unlinked', () => {
    const c = chainSchema(['order', 'invoice', 'ship'], 12, 1);
    c.tables.find((t) => t.id === 's.order_3')!.kind = 'partitioned';
    const parts = ['2024', '2025', '2026'].map((y) => `s.order_3_p${y}`);
    for (const id of parts) c.tables.push({ id, schema: 's', name: id.slice(2), kind: 'partition', comment: null, rowEstimate: null, sizeBytes: null, partitionOf: 's.order_3', partitionBound: null, inherits: [] });
    // only the first partition carries an FK (to its own chain); it must count as the parent's edge, not split the partition off
    c.columns.push({ table: parts[0]!, ordinal: 1, name: 'inv_id', type: 'integer', nullable: true, default: null, identity: null, generated: null, comment: null, sequence: null });
    c.constraints.push({ id: `${parts[0]}.p_inv_fk`, table: parts[0]!, kind: 'foreign', name: 'p_inv_fk', columns: ['inv_id'], definition: null, references: { table: 's.order_7', columns: ['id'], onDelete: 'no action', onUpdate: 'no action', match: 'simple', deferrable: false, initiallyDeferred: false } });
    const rels = deriveRelationships(c, {});
    const a = findClusters(c, rels, findHubs(rels, c.tables.map((t) => t.id).filter((id) => !parts.includes(id)), {}), {});
    for (const p of parts) expect(a.tableCluster[p], p).toBe(a.tableCluster['s.order_3']);
    expect(a.clusters.map((k) => k.name).sort()).toEqual(['hub0', 'order', 'ship']); // the hub's cluster is named after it
    expect(a.clusters.find((k) => k.name === 'unlinked')).toBeUndefined();
  });
  it('two-level partitioning: a sub-partitioned child and its leaves fold into the root, not Louvain', () => {
    const c = chainSchema(['order', 'invoice', 'ship'], 12, 1);
    const root = c.tables.find((t) => t.id === 's.order_3')!; root.kind = 'partitioned';
    const rel = (id: string, kind: 'partitioned' | 'partition', partitionOf: string) => ({ id, schema: 's', name: id.slice(2), kind, comment: null, rowEstimate: null, sizeBytes: null, partitionOf, partitionBound: null, inherits: [] });
    const mid = 's.order_3_y2025', leaves = ['s.order_3_y2025_q1', 's.order_3_y2025_q2'];
    c.tables.push(rel(mid, 'partitioned', 's.order_3'), ...leaves.map((l) => rel(l, 'partition', mid)));
    // Unfolded, the intermediate would join the invoice community through FKs to several invoice tables.
    for (const n of [2, 5, 8]) {
      c.columns.push({ table: mid, ordinal: n, name: `inv${n}_id`, type: 'integer', nullable: true, default: null, identity: null, generated: null, comment: null, sequence: null });
      c.constraints.push({ id: `${mid}.inv${n}_fk`, table: mid, kind: 'foreign', name: `inv${n}_fk`, columns: [`inv${n}_id`], definition: null, references: { table: `s.invoice_${n}`, columns: ['id'], onDelete: 'no action', onUpdate: 'no action', match: 'simple', deferrable: false, initiallyDeferred: false } });
    }
    const roots = partitionRoots(c);
    expect(Object.fromEntries(roots)).toEqual({ [mid]: 's.order_3', [leaves[0]!]: 's.order_3', [leaves[1]!]: 's.order_3' });
    const rels = deriveRelationships(c, {});
    const a = analyze(c);
    for (const id of [mid, ...leaves]) expect(a.tableCluster[id], id).toBe(a.tableCluster['s.order_3']);
    expect(a.clusters.map((k) => k.name).sort()).toEqual(['hub0', 'order', 'ship']); // the hub's cluster is named after it
    // hub denominator: the same hubs as computed over non-partition tables only
    expect(a.hubs).toEqual(findHubs(rels, c.tables.map((t) => t.id).filter((id) => !roots.has(id)), {}));
    const orderCluster = a.clusters.find((k) => k.id === a.tableCluster['s.order_3'])!;
    expect(orderCluster.tables).toEqual(expect.arrayContaining(['s.order_3', mid, ...leaves]));
    expect(a.clusters.filter((k) => k.tables.includes(mid))).toHaveLength(1);
  });
  it('attaches views to the cluster of the tables they read (large schema)', () => {
    const c = chainSchema(['order', 'invoice', 'ship'], 12, 1);
    c.tables.push({ id: 's.order_report', schema: 's', name: 'order_report', kind: 'view', comment: null, rowEstimate: null, sizeBytes: null, partitionOf: null, partitionBound: null, inherits: [] });
    c.viewDependencies.push({ view: 's.order_report', references: 's.order_1' }, { view: 's.order_report', references: 's.order_2' }, { view: 's.order_report', references: 's.ship_1' });
    const rels = deriveRelationships(c, {});
    const a = findClusters(c, rels, findHubs(rels, c.tables.map((t) => t.id), {}), {});
    expect(a.tableCluster['s.order_report']).toBe(a.tableCluster['s.order_1']);
  });
  it('views tie-break to the code-unit-smallest cluster id and fall back to unlinked when they read nothing clustered', () => {
    const c = chainSchema(['a', 'b'], 13, 0);
    const view = (name: string) => ({ id: `s.${name}`, schema: 's', name, kind: 'view' as const, comment: null, rowEstimate: null, sizeBytes: null, partitionOf: null, partitionBound: null, inherits: [] });
    c.tables.push(view('v_tie'), view('v_none'), view('v_view'));
    c.viewDependencies.push({ view: 's.v_tie', references: 's.b_1' }, { view: 's.v_tie', references: 's.a_1' }, { view: 's.v_none', references: 'x.elsewhere' }, { view: 's.v_view', references: 's.v_tie' });
    const { clusters, tableCluster } = findClusters(c, deriveRelationships(c, {}), [], {});
    const ids = [tableCluster['s.a_1']!, tableCluster['s.b_1']!].sort(compareStrings);
    expect(tableCluster['s.v_tie']).toBe(ids[0]);
    expect(tableCluster['s.v_view']).toBe(ids[0]);
    expect(clusters.find((k) => k.id === tableCluster['s.v_none'])?.name).toBe('unlinked');
  });
});
