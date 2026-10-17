// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument } from '@flowerd/core/browser';
import { buildMapGraph, applyMapLayout } from '../app/utils/mapLayout';
import { gridLayout } from '../app/utils/layoutClient';
import { readMapScene, writeMapScene, mapSceneKey, LAYOUT_VERSION } from '../app/utils/mapSceneCache';

const doc = parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/synthetic-500.json'), 'utf8')));
const scene = () => { const { graph, tiles } = buildMapGraph(doc); return applyMapLayout(gridLayout(graph), tiles, doc); };

describe('mapSceneCache', () => {
  beforeEach(() => sessionStorage.clear());
  it('round-trips the scene for the same document', () => {
    expect(readMapScene(doc)).toBeNull();
    const s = scene(); writeMapScene(doc, s);
    expect(readMapScene(doc)).toEqual(s);
  });
  it('an identical document (parsed again) hits; an importance-only, cluster-edge-only or version change misses', () => {
    const s = scene(); writeMapScene(doc, s);
    const again = parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/synthetic-500.json'), 'utf8')));
    expect(mapSceneKey(again)).toBe(mapSceneKey(doc));
    expect(readMapScene(again)).toEqual(s);
    const t0 = doc.analysis.clusters[0]!.tables[0]!;
    const importance = { ...doc, analysis: { ...doc.analysis, importance: { ...doc.analysis.importance, [t0]: (doc.analysis.importance[t0] ?? 0) + 5 } } };
    expect(mapSceneKey(importance)).not.toBe(mapSceneKey(doc));
    expect(readMapScene(importance)).toBeNull();
    const edges = { ...doc, analysis: { ...doc.analysis, clusterEdges: doc.analysis.clusterEdges.map((e, i) => (i ? e : { ...e, auditCount: e.auditCount + 1 })) } };
    expect(mapSceneKey(edges)).not.toBe(mapSceneKey(doc));
    expect(readMapScene(edges)).toBeNull();
    expect(mapSceneKey(doc, `${LAYOUT_VERSION}-next`)).not.toBe(mapSceneKey(doc));
  });
  it('rejects a stored scene missing a cluster or a tile (not only extra ones)', () => {
    const s = scene();
    sessionStorage.setItem(mapSceneKey(doc)!, JSON.stringify({ ...s, clusters: s.clusters.slice(1) }));
    expect(readMapScene(doc)).toBeNull();
    sessionStorage.setItem(mapSceneKey(doc)!, JSON.stringify({ ...s, clusters: s.clusters.map((c, i) => (i ? c : { ...c, tiles: c.tiles.slice(1) })) }));
    expect(readMapScene(doc)).toBeNull();
  });
  it('ignores a scene whose clusters differ (same fingerprint, different analysis) and unreadable entries', () => {
    writeMapScene(doc, scene());
    const renamed = { ...doc, analysis: { ...doc.analysis, clusters: doc.analysis.clusters.map((c, i) => (i ? c : { ...c, id: `${c.id}-x` })) } };
    expect(mapSceneKey(renamed)).not.toBe(mapSceneKey(doc));
    expect(readMapScene(renamed)).toBeNull();
    sessionStorage.setItem(mapSceneKey(doc)!, '{not json');
    expect(readMapScene(doc)).toBeNull();
    sessionStorage.setItem(mapSceneKey(doc)!, JSON.stringify({ clusters: [{ id: 'nope', tiles: [], x: 0, y: 0 }], ribbons: [], bounds: { width: 1 } }));
    expect(readMapScene(doc)).toBeNull();
  });
  it('keeps working when storage throws', () => {
    const orig = Object.getOwnPropertyDescriptor(window, 'sessionStorage')!;
    Object.defineProperty(window, 'sessionStorage', { configurable: true, get() { throw new Error('blocked'); } });
    try {
      expect(() => writeMapScene(doc, scene())).not.toThrow();
      expect(readMapScene(doc)).toBeNull();
    } finally { Object.defineProperty(window, 'sessionStorage', orig); }
  });
  it('keeps only the current document\'s scene', () => {
    sessionStorage.setItem('flowerd:map-scene:v2:other:abc', '{}');
    sessionStorage.setItem('flowerd:unrelated', 'x');
    writeMapScene(doc, scene());
    expect(sessionStorage.getItem('flowerd:map-scene:v2:other:abc')).toBeNull();
    expect(sessionStorage.getItem('flowerd:unrelated')).toBe('x');
  });
});
