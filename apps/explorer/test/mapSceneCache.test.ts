// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument } from '@flowerd/core/browser';
import { buildMapGraph, applyMapLayout } from '../app/utils/mapLayout';
import { gridLayout } from '../app/utils/layoutClient';
import { readMapScene, writeMapScene, mapSceneKey } from '../app/utils/mapSceneCache';

const doc = parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/synthetic-500.json'), 'utf8')));
const scene = () => { const { graph, tiles } = buildMapGraph(doc); return applyMapLayout(gridLayout(graph), tiles, doc); };

describe('mapSceneCache', () => {
  beforeEach(() => sessionStorage.clear());
  it('round-trips the scene for the same document', () => {
    expect(readMapScene(doc)).toBeNull();
    const s = scene(); writeMapScene(doc, s);
    expect(readMapScene(doc)).toEqual(s);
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
    sessionStorage.setItem('flowerd:map-scene:v1:other:abc', '{}');
    sessionStorage.setItem('flowerd:unrelated', 'x');
    writeMapScene(doc, scene());
    expect(sessionStorage.getItem('flowerd:map-scene:v1:other:abc')).toBeNull();
    expect(sessionStorage.getItem('flowerd:unrelated')).toBe('x');
  });
});
