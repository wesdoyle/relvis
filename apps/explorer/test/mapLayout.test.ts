import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import ELK from 'elkjs/lib/elk.bundled.js';
import { parseDocument, type SchemaDocument } from '@verdant/core/browser';
import { buildDocumentFromCatalog } from '@verdant/core';
import { buildMapGraph, applyMapLayout, layoutMap, separate, fitLabel, hubClusters, TILE_W, TILE_H, CLUSTER_GAP, CLUSTER_HEADER } from '../app/utils/mapLayout';
import { gridLayout } from '../app/utils/layoutClient';
import type { LayoutRequest } from '../app/utils/layoutTypes';

const load = (f: string) => parseDocument(JSON.parse(readFileSync(new URL(`../../../packages/core/fixtures/${f}`, import.meta.url), 'utf8')));
const doc = load('synthetic-500.json');
const pagila = load('pagila.json');

describe('mapLayout', () => {
  it('one ELK node per cluster, one edge per cluster edge, tiles ordered by importance', () => {
    const { graph, tiles } = buildMapGraph(doc);
    expect(graph.children!.length).toBe(doc.analysis.clusters.length);
    expect(graph.edges!.length).toBe(doc.analysis.clusterEdges.length);
    const first = doc.analysis.clusters[0]!; const t = tiles.get(first.id)!;
    expect(t.length).toBe(first.tables.length);
    for (let i = 1; i < t.length; i++) expect(doc.analysis.importance[t[i]!.id]!).toBeLessThanOrEqual(doc.analysis.importance[t[i - 1]!.id]!);
  });
  it('tiles never overlap inside a cluster and fit the cluster box', () => {
    const { graph, tiles } = buildMapGraph(doc);
    for (const c of graph.children!) {
      const t = tiles.get(c.id)!;
      for (const a of t) { expect(a.x + TILE_W).toBeLessThanOrEqual(c.width!); expect(a.y + TILE_H).toBeLessThanOrEqual(c.height!); }
      for (let i = 0; i < t.length; i++) for (let j = i + 1; j < t.length; j++) { const a = t[i]!, b = t[j]!; expect(a.x + TILE_W <= b.x || b.x + TILE_W <= a.x || a.y + TILE_H <= b.y || b.y + TILE_H <= a.y).toBe(true); }
    }
  });
  it('applyMapLayout produces cluster-local tiles and ribbons', () => {
    const { graph, tiles } = buildMapGraph(doc);
    const scene = applyMapLayout(gridLayout(graph), tiles, doc);
    expect(scene.clusters.flatMap((c) => c.tiles).length).toBe(doc.catalog.tables.length);
    // tiles are relative to their cluster box (the view draws them inside the cluster's translate)
    for (const c of scene.clusters) for (const t of c.tiles) {
      expect(t.x).toBeGreaterThanOrEqual(0); expect(t.y).toBeGreaterThanOrEqual(CLUSTER_HEADER);
      expect(t.x + TILE_W).toBeLessThanOrEqual(c.width); expect(t.y + TILE_H).toBeLessThanOrEqual(c.height);
    }
    expect(scene.clusters.some((c) => c.x !== 0)).toBe(true);
    expect(scene.ribbons.length).toBe(doc.analysis.clusterEdges.length);
    expect(scene.bounds.width).toBeGreaterThan(0);
  });
  it('ribbon endpoints lie on the boundary of their cluster rectangles', () => {
    const { graph, tiles } = buildMapGraph(doc);
    const scene = applyMapLayout(gridLayout(graph), tiles, doc);
    const byId = new Map(scene.clusters.map((c) => [c.id, c]));
    const onEdge = (px: number, py: number, c: { x: number; y: number; width: number; height: number }) =>
      (Math.abs(px - c.x) < 1e-6 || Math.abs(px - c.x - c.width) < 1e-6 || Math.abs(py - c.y) < 1e-6 || Math.abs(py - c.y - c.height) < 1e-6)
      && px >= c.x - 1e-6 && px <= c.x + c.width + 1e-6 && py >= c.y - 1e-6 && py <= c.y + c.height + 1e-6;
    for (const r of scene.ribbons) { expect(onEdge(r.x1, r.y1, byId.get(r.from)!)).toBe(true); expect(onEdge(r.x2, r.y2, byId.get(r.to)!)).toBe(true); }
  });
  // Real ELK in node can stall for tens of seconds on some hosts; run it with VERDANT_ELK_TESTS=1.
  it.runIf(process.env.VERDANT_ELK_TESTS === '1')('with the bundled ELK stress layout and overlap pass, clusters do not overlap', async () => {
    const { graph, tiles } = buildMapGraph(doc);
    const elk = new ELK();
    const client = { layout: async (r: LayoutRequest) => ({ id: r.id, graph: await elk.layout(r.graph), ms: 0, fallback: false }) };
    const out = await layoutMap(graph, client, 'map');
    // The overlap pass, not the final guard, does the work: SPOrE can leave a pair a few pixels short of the gap (on
    // synthetic-500 one pair is 5.4px short), which the guard closes without moving any box far.
    const boxes = out.graph.children!.map((c) => ({ x: c.x!, y: c.y!, width: c.width!, height: c.height! }));
    const before = boxes.map((x) => ({ ...x })); separate(boxes);
    for (let i = 0; i < boxes.length; i++) expect(Math.hypot(boxes[i]!.x - before[i]!.x, boxes[i]!.y - before[i]!.y)).toBeLessThan(CLUSTER_GAP / 4);
    const scene = applyMapLayout(out.graph, tiles, doc);
    const cs = scene.clusters;
    for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) {
      const a = cs[i]!, b = cs[j]!;
      expect(a.x + a.width + CLUSTER_GAP <= b.x + 1e-6 || b.x + b.width + CLUSTER_GAP <= a.x + 1e-6 || a.y + a.height + CLUSTER_GAP <= b.y + 1e-6 || b.y + b.height + CLUSTER_GAP <= a.y + 1e-6).toBe(true);
    }
  }, 120_000); // ELK itself takes well under a second; the margin absorbs rare host scheduling stalls seen locally
});

describe('mapLayout partitions and edge cases', () => {
  it('separate leaves boxes alone that are the gap apart up to floating-point rounding', () => {
    const boxes = [{ x: 528.3280570109109, y: 0, width: 494, height: 216 }, { x: 528.3280570109109 + 494 + CLUSTER_GAP + 1e-13 - 2e-13, y: 0, width: 494, height: 216 }];
    const before = JSON.stringify(boxes); separate(boxes); expect(JSON.stringify(boxes)).toBe(before);
  });
  it('a partitioned parent is one tile carrying its partition count; partitions get no tiles', () => {
    const { graph, tiles } = buildMapGraph(pagila);
    const scene = applyMapLayout(gridLayout(graph), tiles, pagila);
    const all = scene.clusters.flatMap((c) => c.tiles);
    expect(all.length).toBe(pagila.catalog.tables.filter((t) => !t.partitionOf).length);
    expect(all.some((t) => t.kind === 'partition')).toBe(false);
    expect(all.find((t) => t.id === 'public.payment')!.partitions).toBe(55);
    expect(all.find((t) => t.id === 'public.actor_info')!.kind).toBe('view');
  });
  it('multi-level partitioning folds into the root tile with every descendant partition counted', () => {
    const base = pagila.catalog.tables.find((t) => t.id === 'public.actor')!;
    const rel = (id: string, kind: 'partitioned' | 'partition', partitionOf: string | null) => ({ ...base, id, name: id.split('.')[1]!, kind, partitionOf });
    const extra = [rel('public.events', 'partitioned', null), rel('public.events_2025', 'partitioned', 'public.events'),
      rel('public.events_2025_01', 'partition', 'public.events_2025'), rel('public.events_2025_02', 'partition', 'public.events_2025'), rel('public.events_2026', 'partition', 'public.events')];
    const ids = extra.map((t) => t.id);
    const d: SchemaDocument = { ...pagila, catalog: { ...pagila.catalog, tables: [...pagila.catalog.tables, ...extra] },
      analysis: { ...pagila.analysis, clusters: pagila.analysis.clusters.map((c) => ({ ...c, tables: [...c.tables, ...ids] })) } };
    const { graph, tiles } = buildMapGraph(d);
    const all = applyMapLayout(gridLayout(graph), tiles, d).clusters.flatMap((c) => c.tiles);
    expect(all.find((t) => t.id === 'public.events')!.partitions).toBe(4);
    for (const id of ids.slice(1)) expect(all.some((t) => t.id === id)).toBe(false);
    expect(all.find((t) => t.id === 'public.payment')!.partitions).toBe(55);
  });
  it('agrees with core clustering on a two-level chain analysed by core', () => {
    const c = structuredClone(doc.catalog);
    const rootId = doc.analysis.clusters.find((k) => k.id.includes(':'))!.tables[0]!;
    const other = doc.analysis.clusters.filter((k) => k.id.includes(':') && k.id !== doc.analysis.tableCluster[rootId]).slice(0, 3).map((k) => k.tables[0]!);
    const root = c.tables.find((t) => t.id === rootId)!; root.kind = 'partitioned';
    const schema = root.schema;
    const rel = (name: string, kind: 'partitioned' | 'partition', partitionOf: string) => ({ ...root, id: `${schema}.${name}`, name, kind, partitionOf, comment: null });
    const mid = rel(`${root.name}_y2025`, 'partitioned', rootId);
    const leaves = [rel(`${root.name}_y2025_q1`, 'partition', mid.id), rel(`${root.name}_y2025_q2`, 'partition', mid.id)];
    c.tables.push(mid, ...leaves);
    // Unfolded, the intermediate would be pulled towards other clusters by these FKs.
    other.forEach((target, n) => {
      c.columns.push({ table: mid.id, ordinal: 100 + n, name: `x${n}_id`, type: 'integer', nullable: true, default: null, identity: null, generated: null, comment: null, sequence: null });
      c.constraints.push({ id: `${mid.id}.x${n}_fk`, table: mid.id, kind: 'foreign', name: `x${n}_fk`, columns: [`x${n}_id`], definition: null, references: { table: target, columns: ['id'], onDelete: 'no action', onUpdate: 'no action', match: 'simple', deferrable: false, initiallyDeferred: false } });
    });
    const d = buildDocumentFromCatalog(c);
    const { graph, tiles } = buildMapGraph(d);
    const scene = applyMapLayout(gridLayout(graph), tiles, d);
    const all = scene.clusters.flatMap((k) => k.tiles.map((t) => ({ ...t, cluster: k.id })));
    expect(all.find((t) => t.id === rootId)!.partitions).toBe(3);
    for (const id of [mid.id, ...leaves.map((l) => l.id)]) { expect(all.some((t) => t.id === id)).toBe(false); expect(d.analysis.tableCluster[id]).toBe(d.analysis.tableCluster[rootId]); }
    // every tile sits in the cluster core assigned it, and every non-partition relation has exactly one tile
    for (const t of all) expect(t.cluster).toBe(d.analysis.tableCluster[t.id]);
    expect(all.length).toBe(c.tables.length - 3); // minus the intermediate and two leaves
  });
  it('a cluster with no tiles is skipped along with its edges', () => {
    const part = pagila.catalog.tables.find((t) => t.partitionOf)!.id;
    const d: SchemaDocument = { ...pagila, analysis: { ...pagila.analysis,
      clusters: [...pagila.analysis.clusters, { id: 'archive', schema: 'archive', name: 'archive', tables: [part] }],
      clusterEdges: [{ from: 'archive', to: 'public', count: 1, auditCount: 0 }] } };
    const { graph, tiles } = buildMapGraph(d);
    expect(graph.children!.map((c) => c.id)).toEqual(['public']);
    expect(graph.edges).toEqual([]);
    expect(applyMapLayout(gridLayout(graph), tiles, d).ribbons).toEqual([]);
  });
  it('a single cluster is placed at the origin without calling the layout engine', async () => {
    const calls: LayoutRequest[] = [];
    const client = { layout: async (r: LayoutRequest) => { calls.push(r); return { id: r.id, graph: gridLayout(r.graph), ms: 1, fallback: false }; } };
    const { graph } = buildMapGraph(pagila);
    const out = await layoutMap(graph, client, 'map');
    expect(calls).toHaveLength(0);
    expect(out.graph.children![0]).toMatchObject({ x: 0, y: 0 });
    await layoutMap(buildMapGraph(doc).graph, client, 'map');
    expect(calls.map((c) => c.graph.layoutOptions?.['elk.algorithm'])).toEqual(['org.eclipse.elk.stress', 'org.eclipse.elk.sporeOverlap']);
  });
});

describe('separate', () => {
  it('pushes overlapping boxes apart to the gap', () => {
    const boxes = [{ x: 0, y: 0, width: 100, height: 100 }, { x: 50, y: 10, width: 100, height: 100 }, { x: 60, y: 60, width: 50, height: 50 }];
    separate(boxes, 10);
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!, b = boxes[j]!;
      expect(a.x + a.width + 10 <= b.x + 1e-6 || b.x + b.width + 10 <= a.x + 1e-6 || a.y + a.height + 10 <= b.y + 1e-6 || b.y + b.height + 10 <= a.y + 1e-6).toBe(true);
    }
  });
});

describe('fitLabel', () => {
  it('keeps short names and middle-truncates long ones to the limit', () => {
    expect(fitLabel('customer')).toBe('customer');
    const s = fitLabel('customer_customer_item_25_attachment', 21);
    expect(s).toHaveLength(21); expect(s.startsWith('customer_c')).toBe(true); expect(s.endsWith('attachment')).toBe(true); expect(s).toContain('…');
  });
});

describe('hubClusters', () => {
  it('marks clusters linked to a large share of the map (synthetic: the clusters of the tenants and users hubs)', () => {
    const hubHomes = ['core.tenants', 'core.users'].map((t) => doc.analysis.tableCluster[t]!).sort();
    expect([...hubClusters(doc.analysis.clusterEdges, doc.analysis.clusters.length)].sort()).toEqual(hubHomes);
  });
  it('never marks clusters on a small map', () => {
    const e = [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }, { from: 'a', to: 'd' }];
    expect(hubClusters(e, 4).size).toBe(0);
  });
});
