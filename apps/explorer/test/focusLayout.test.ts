import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument, neighborhood } from '@flowerd/core/browser';
import { buildFocusGraph, applyFocusLayout } from '../app/utils/focusLayout';
import { gridLayout } from '../app/utils/layoutClient';

const doc = parseDocument(JSON.parse(readFileSync(new URL('../../../packages/core/fixtures/tiny.json', import.meta.url), 'utf8')));
const nbOpts = { depth: 1 as const, cap: 40, hidden: new Set<string>(), includeAudit: true, collapseJunctions: false };

describe('buildFocusGraph', () => {
  it('creates one node per table with ports on FK/PK rows and layered RIGHT options', () => {
    const nb = neighborhood(doc, 'app.users', nbOpts);
    const { graph, meta } = buildFocusGraph(doc, nb, { folded: new Set(nb.tables) });
    expect(graph.layoutOptions?.['elk.algorithm']).toBe('layered');
    expect(graph.layoutOptions?.['elk.direction']).toBe('RIGHT');
    expect(graph.children?.map((c) => c.id).sort()).toEqual([...nb.tables].sort());
    const users = graph.children!.find((c) => c.id === 'app.users')!;
    expect(users.layoutOptions?.['elk.portConstraints']).toBe('FIXED_POS');
    const pkPort = users.ports!.find((p) => p.id === 'app.users|id|out')!;
    expect(pkPort.x).toBe(users.width); // east side
    const teams = graph.children!.find((c) => c.id === 'app.teams')!;
    expect(teams.ports!.find((p) => p.id === 'app.teams|owner_id|in')!.x).toBe(0); // west side
    const e = graph.edges!.find((e) => e.id === 'app.teams.teams_owner_fk')!;
    expect(e.sources).toEqual(['app.users|id|out']); expect(e.targets).toEqual(['app.teams|owner_id|in']);
    expect(meta.edges.get(e.id)?.kind).toBe('fk');
  });
  it('self-referencing FK is kept out of ELK edges and flagged selfLoop', () => {
    const nb = neighborhood(doc, 'app.projects', nbOpts);
    const { graph, meta } = buildFocusGraph(doc, nb, { folded: new Set() });
    expect(graph.edges!.some((e) => e.id === 'app.projects.projects_parent_fk')).toBe(false);
    expect(meta.edges.get('app.projects.projects_parent_fk')?.selfLoop).toBe(true);
  });
  it('junction collapse yields a junction edge between left and right', () => {
    const nb = neighborhood(doc, 'app.users', { ...nbOpts, collapseJunctions: true });
    const { graph, meta } = buildFocusGraph(doc, nb, { folded: new Set() });
    const j = graph.edges!.find((e) => e.id === 'junction:app.memberships')!;
    expect(j).toBeTruthy(); expect(meta.edges.get(j.id)?.kind).toBe('junction');
  });
  it('view dependencies become dashed view edges when views are shown', () => {
    const nb = neighborhood(doc, 'app.tasks', { ...nbOpts, includeViews: true });
    const { meta } = buildFocusGraph(doc, nb, { folded: new Set(), includeViews: true });
    expect([...meta.edges.values()].some((e) => e.kind === 'view' && e.from === 'app.open_tasks')).toBe(true);
  });
  it('skips relationships whose tables are missing (Review Focus 1) and keeps mutual FKs distinct (Review Focus 3)', () => {
    const d2 = structuredClone(doc);
    d2.analysis.relationships.push({ id: 'x', from: 'app.users', fromColumns: ['id'], to: 'gone.t', toColumns: ['id'], fromCardinality: 'many', fromOptional: false, audit: false });
    d2.analysis.relationships.push({ id: 'app.users.mutual', from: 'app.users', fromColumns: ['id'], to: 'app.profiles', toColumns: ['user_id'], fromCardinality: 'one', fromOptional: false, audit: false });
    const nb = neighborhood(d2, 'app.users', nbOpts);
    const { graph } = buildFocusGraph(d2, nb, { folded: new Set() });
    expect(graph.edges!.some((e) => e.id === 'x')).toBe(false);
    const ids = graph.edges!.filter((e) => e.id.includes('profiles') || e.id.includes('mutual')).map((e) => e.id);
    expect(new Set(ids).size).toBe(2);
  });
  it('zero-column table has no ports (Review Focus 2)', () => {
    const d2 = structuredClone(doc);
    d2.catalog.tables.push({ id: 'app.empty', schema: 'app', name: 'empty', kind: 'table', comment: null, rowEstimate: null, sizeBytes: null, partitionOf: null, partitionBound: null, inherits: [] });
    const nb = { tables: ['app.empty'], relationships: [], truncated: {}, junctionEdges: [] };
    const { graph } = buildFocusGraph(d2, nb, { folded: new Set() });
    expect(graph.children![0]!.ports ?? []).toHaveLength(0);
    expect(graph.children![0]!.height).toBe(34);
  });
  it('previous positions are passed as interactive hints', () => {
    const nb = neighborhood(doc, 'app.users', nbOpts);
    const { graph } = buildFocusGraph(doc, nb, { folded: new Set(), previous: new Map([['app.users', { x: 100, y: 200 }]]) });
    expect(graph.layoutOptions?.['elk.layered.crossingMinimization.strategy']).toBe('INTERACTIVE');
    expect(graph.children!.find((c) => c.id === 'app.users')).toMatchObject({ x: 100, y: 200 });
  });
});

describe('applyFocusLayout', () => {
  it('maps a laid-out graph to a scene with bounds and self-loop points', () => {
    const nb = neighborhood(doc, 'app.projects', nbOpts);
    const { graph, meta } = buildFocusGraph(doc, nb, { folded: new Set() });
    const scene = applyFocusLayout(gridLayout(graph), meta);
    expect(scene.nodes.length).toBe(nb.tables.length);
    const loop = scene.edges.find((e) => e.id === 'app.projects.projects_parent_fk')!;
    expect(loop.points.length).toBeGreaterThanOrEqual(4);
    expect(scene.bounds.width).toBeGreaterThan(0);
  });
});
