import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument, neighborhood } from '@flowerd/core/browser';
import { buildFocusGraph, applyFocusLayout, anchorY, type FocusMeta } from '../app/utils/focusLayout';
import { HEADER_H, STUB, tableSize } from '../app/utils/geometry';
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
    expect(graph.layoutOptions?.['elk.layered.layering.strategy']).toBeUndefined();
    expect(graph.layoutOptions?.['elk.layered.cycleBreaking.strategy']).toBeUndefined();
  });
  it('new nodes are seeded one layer left of tables that reference them and right of tables they reference', () => {
    const nb = neighborhood(doc, 'app.teams', { ...nbOpts, depth: 2 });
    const { graph } = buildFocusGraph(doc, nb, { folded: new Set(), previous: new Map([['app.teams', { x: 1000, y: 200 }]]) });
    const byId = new Map(graph.children!.map((c) => [c.id, c]));
    const teams = byId.get('app.teams')!;
    // app.teams.owner_id references app.users: users is a parent, seeded left
    const users = byId.get('app.users')!;
    expect(users.x! + users.width!).toBeLessThan(teams.x!); expect(users.y).toBe(200);
    const owner = (p: string) => p.slice(0, p.indexOf('|'));
    const referencing = graph.edges!.filter((e) => owner(e.sources[0]!) === 'app.teams').map((e) => byId.get(owner(e.targets[0]!))!);
    expect(referencing.length).toBeGreaterThan(0);
    for (const r of referencing) expect(r.x).toBe(teams.x! + teams.width! + 90);
  });
});

describe('buildFocusGraph schema prefix', () => {
  const synthetic = parseDocument(JSON.parse(readFileSync(new URL('../../../packages/core/fixtures/synthetic-500.json', import.meta.url), 'utf8')));
  it('is off when every table in the neighbourhood shares a schema', () => {
    const nb = neighborhood(doc, 'app.users', nbOpts);
    expect(buildFocusGraph(doc, nb, { folded: new Set() }).meta.showSchema).toBe(false);
  });
  it('is on when the neighbourhood spans schemas, and node widths include the prefix', () => {
    const nb = neighborhood(synthetic, 'analytics.campaign', nbOpts);
    expect(new Set(nb.tables.map((t) => t.split('.')[0])).size).toBeGreaterThan(1);
    const { graph, meta } = buildFocusGraph(synthetic, nb, { folded: new Set(nb.tables) });
    expect(meta.showSchema).toBe(true);
    const node = graph.children!.find((c) => c.id === 'analytics.campaign')!;
    const t = synthetic.catalog.tables.find((x) => x.id === 'analytics.campaign')!;
    const cols = synthetic.catalog.columns.filter((c) => c.table === t.id);
    expect(node.width).toBe(tableSize(t, cols, { folded: true, showSchema: true }).width);
  });
});

describe('buildFocusGraph with folded partitions', () => {
  const pagila = parseDocument(JSON.parse(readFileSync(new URL('../../../packages/core/fixtures/pagila.json', import.meta.url), 'utf8')));
  it('relationships remapped from a partition to its root use the root\'s column ports', () => {
    const nb = neighborhood(pagila, 'public.address', { ...nbOpts, depth: 2 });
    const { graph } = buildFocusGraph(pagila, nb, { folded: new Set() });
    expect(graph.children!.some((c) => c.id.startsWith('public.payment_p'))).toBe(false);
    const toCustomer = graph.edges!.find((e) => e.targets[0] === 'public.payment|customer_id|in');
    expect(toCustomer?.sources).toEqual(['public.customer|customer_id|out']);
  });
  it('a remapped column the root does not have anchors on the root header', () => {
    const d2 = structuredClone(pagila);
    d2.analysis.relationships.push({ id: 'public.payment_p2022_01.only_on_partition', from: 'public.payment_p2022_01', fromColumns: ['partition_only_col'], to: 'public.customer', toColumns: ['customer_id'], fromCardinality: 'many', fromOptional: true, audit: false });
    const nb = neighborhood(d2, 'public.customer', nbOpts);
    const { graph } = buildFocusGraph(d2, nb, { folded: new Set() });
    const e = graph.edges!.find((x) => x.id === 'public.payment_p2022_01.only_on_partition')!;
    expect(e.targets).toEqual(['public.payment|partition_only_col|in']);
    const port = graph.children!.find((c) => c.id === 'public.payment')!.ports!.find((p) => p.id === e.targets[0])!;
    expect(port.y).toBe(HEADER_H / 2);
  });
});

describe('buildFocusGraph view and sub-partition edges', () => {
  const mk = (name: string, kind: string, partitionOf: string | null) => ({ id: `app.${name}`, schema: 'app', name, kind, comment: null, rowEstimate: null, sizeBytes: null, partitionOf: partitionOf ? `app.${partitionOf}` : null, partitionBound: null, inherits: [] as string[] });
  const d = structuredClone(doc) as typeof doc;
  d.catalog.tables = [mk('root', 'partitioned', null), mk('mid', 'partitioned', 'root'), mk('leaf', 'partition', 'mid'), mk('leaf2', 'partition', 'mid'), mk('v', 'view', null)] as typeof doc.catalog.tables;
  d.catalog.columns = []; d.catalog.constraints = []; d.analysis.relationships = []; d.analysis.junctions = [];
  d.catalog.viewDependencies = [{ view: 'app.v', references: 'app.leaf' }, { view: 'app.v', references: 'app.leaf2' }] as typeof doc.catalog.viewDependencies;
  const o = { ...nbOpts, includeViews: true };
  it('view edges to a folded partition are drawn to its top root, deduplicated', () => {
    const nb = neighborhood(d, 'app.v', o);
    const { meta } = buildFocusGraph(d, nb, { folded: new Set(), includeViews: true });
    const views = [...meta.edges.values()].filter((e) => e.kind === 'view');
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({ from: 'app.v', to: 'app.root' });
  });
  it('a partition focus whose parent is folded draws its partition edge to the top root', () => {
    const nb = neighborhood(d, 'app.leaf', o);
    expect(nb.tables).toContain('app.root'); expect(nb.tables).not.toContain('app.mid');
    const { meta } = buildFocusGraph(d, nb, { folded: new Set(), includeViews: true });
    const parts = [...meta.edges.values()].filter((e) => e.kind === 'partition');
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ from: 'app.leaf', to: 'app.root' });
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
  it('bounds cover every node and edge point (including self-loops) with a 24px margin and no forced origin', () => {
    const nb = neighborhood(doc, 'app.projects', nbOpts);
    const { graph, meta } = buildFocusGraph(doc, nb, { folded: new Set() });
    const laid = gridLayout(graph);
    // Shift everything far from the origin; bounds must follow rather than include (0,0).
    laid.children = laid.children!.map((c) => ({ ...c, x: (c.x ?? 0) + 1000, y: (c.y ?? 0) + 500 }));
    const scene = applyFocusLayout(laid, meta);
    const xs = [...scene.nodes.flatMap((n) => [n.x, n.x + n.width]), ...scene.edges.flatMap((e) => e.points.map((p) => p.x))];
    const ys = [...scene.nodes.flatMap((n) => [n.y, n.y + n.height]), ...scene.edges.flatMap((e) => e.points.map((p) => p.y))];
    const b = scene.bounds;
    expect(b.x).toBe(Math.min(...xs) - 24); expect(b.y).toBe(Math.min(...ys) - 24);
    expect(b.x + b.width).toBe(Math.max(...xs) + 24); expect(b.y + b.height).toBe(Math.max(...ys) + 24);
    const loop = scene.edges.find((e) => e.id === 'app.projects.projects_parent_fk')!;
    const n = scene.nodes.find((x) => x.id === 'app.projects')!;
    expect(Math.max(...loop.points.map((p) => p.x))).toBeGreaterThan(n.x + n.width + STUB);
  });
  it('bounds include edge bend points outside every node', () => {
    const meta: FocusMeta = { showSchema: false, tables: new Map(), edges: new Map([['e', { kind: 'fk', from: 'b', to: 'a', selfLoop: false }]]) };
    const scene = applyFocusLayout({ id: 'root', children: [{ id: 'a', x: 0, y: 0, width: 100, height: 50 }, { id: 'b', x: 200, y: 0, width: 100, height: 50 }],
      edges: [{ id: 'e', sources: [], targets: [], sections: [{ id: 's', startPoint: { x: 100, y: 25 }, bendPoints: [{ x: 150, y: -80 }], endPoint: { x: 200, y: 25 } }] }] }, meta);
    expect(scene.bounds).toEqual({ x: -24, y: -104, width: 348, height: 178 });
  });
  it('a column that is not shown anchors at the header centre for both ports and self-loops', () => {
    const nb = neighborhood(doc, 'app.projects', nbOpts);
    const { meta } = buildFocusGraph(doc, nb, { folded: new Set() });
    const tm = meta.tables.get('app.projects')!;
    expect(anchorY(tm, undefined)).toBe(HEADER_H / 2);
    expect(anchorY(tm, 'no_such_column')).toBe(HEADER_H / 2);
    const d2 = structuredClone(doc);
    d2.analysis.relationships.push({ id: 'ghost', from: 'app.projects', fromColumns: ['ghost_col'], to: 'app.projects', toColumns: ['ghost_pk'], fromCardinality: 'many', fromOptional: true, audit: false });
    const nb2 = neighborhood(d2, 'app.projects', nbOpts);
    const built = buildFocusGraph(d2, nb2, { folded: new Set() });
    const scene = applyFocusLayout(gridLayout(built.graph), built.meta);
    const n = scene.nodes.find((x) => x.id === 'app.projects')!;
    const loop = scene.edges.find((e) => e.id === 'ghost')!;
    expect(loop.points[0]!.y - n.y).toBe(HEADER_H / 2);
    expect(loop.points.at(-1)!.y - n.y).toBe(HEADER_H / 2);
    // ports: junction edges have no column, so they anchor on the header too
    const nbj = neighborhood(doc, 'app.users', { ...nbOpts, collapseJunctions: true });
    const gj = buildFocusGraph(doc, nbj, { folded: new Set() }).graph;
    const port = gj.children!.flatMap((c) => c.ports ?? []).find((p) => p.id.includes('|_|'))!;
    expect(port.y).toBe(HEADER_H / 2);
  });
});

describe('wide scenes', () => {
  it('bound the layer size with Coffman-Graham layering above WIDE_SCENE tables only', async () => {
    const { readFileSync } = await import('node:fs');
    const { parseDocument, neighborhood } = await import('@flowerd/core/browser');
    const { buildFocusGraph, WIDE_SCENE, LAYER_BOUND } = await import('../app/utils/focusLayout');
    const syn = parseDocument(JSON.parse(readFileSync(new URL('../../../packages/core/fixtures/synthetic-500.json', import.meta.url), 'utf8')));
    const o = { depth: 1 as const, cap: 40, hidden: new Set<string>(), includeAudit: true, collapseJunctions: false, includeViews: false };
    const hub = neighborhood(syn, 'core.tenants', o);
    expect(hub.tables.length).toBeGreaterThan(WIDE_SCENE);
    const wide = buildFocusGraph(syn, hub, { folded: new Set(hub.tables) }).graph.layoutOptions!;
    expect(wide['elk.layered.layering.strategy']).toBe('COFFMAN_GRAHAM');
    expect(wide['elk.layered.layering.coffmanGraham.layerBound']).toBe(String(LAYER_BOUND));
    const small = neighborhood(syn, 'core.tenants', { ...o, cap: WIDE_SCENE });
    expect(buildFocusGraph(syn, small, { folded: new Set(small.tables) }).graph.layoutOptions!['elk.layered.layering.strategy']).toBeUndefined();
  });
});
