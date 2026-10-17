import { partitionRoots, type Column, type Neighborhood, type Relationship, type SchemaDocument } from '@verdant/core/browser';
import type { ElkNode, ElkExtendedEdge, ElkPort } from './layoutTypes';
import { tableSize, rowCenterY, STUB, HEADER_H, MIN_W } from './geometry';

export const BOUNDS_MARGIN = 24;

export interface EdgeMeta { kind: 'fk' | 'junction' | 'view' | 'partition' | 'inherit'; from: string; to: string; fromColumn?: string; toColumn?: string; rel?: Relationship; selfLoop: boolean; junction?: string }
export interface TableMeta { width: number; height: number; shownColumns: Column[]; foldedCount: number; rowIndex: Map<string, number> }
/** `showSchema`: the neighbourhood spans more than one schema, so table boxes show a "schema." prefix (spec 10). */
export interface FocusMeta { showSchema: boolean; tables: Map<string, TableMeta>; edges: Map<string, EdgeMeta> }
export interface FocusScene { nodes: Array<{ id: string; x: number; y: number; width: number; height: number }>; edges: Array<{ id: string; points: Array<{ x: number; y: number }>; meta: EdgeMeta }>; bounds: { x: number; y: number; width: number; height: number } }

const BASE_OPTIONS: Record<string, string> = {
  'elk.algorithm': 'layered', 'elk.direction': 'RIGHT', 'elk.edgeRouting': 'ORTHOGONAL',
  'elk.layered.spacing.nodeNodeBetweenLayers': '90', 'elk.spacing.nodeNode': '36', 'elk.spacing.edgeNode': '24', 'elk.spacing.edgeEdge': '12',
  'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX', 'elk.layered.mergeEdges': 'false', 'elk.portAlignment.default': 'CENTER',
};
// Only crossing minimisation reads the previous positions: it keeps the vertical order of tables that were already
// on screen. Cycle breaking and layering stay at their defaults so referenced tables always sit left of referencing ones.
const INTERACTIVE: Record<string, string> = { 'elk.layered.crossingMinimization.strategy': 'INTERACTIVE' };
/**
 * Scenes with more than WIDE_SCENE tables (typically a hub with dozens of referencing tables) would put most of them in
 * one very tall layer. Coffman-Graham layering caps each layer at LAYER_BOUND tables, so the referencing tables spread
 * over several columns, still to the right of what they reference. (ELK's graph wrapping does not help here: it cuts
 * between layers, and such a scene has only two or three.) Measured on synthetic-500 `core.tenants` at depth 1:
 * 1479×10901 becomes about 2400×4500, with no backwards edges.
 */
export const WIDE_SCENE = 20, LAYER_BOUND = 8;
const BOUNDED_LAYERS: Record<string, string> = { 'elk.layered.layering.strategy': 'COFFMAN_GRAHAM', 'elk.layered.layering.coffmanGraham.layerBound': String(LAYER_BOUND) };
const LAYER_GAP = Number(BASE_OPTIONS['elk.layered.spacing.nodeNodeBetweenLayers']);

export function buildFocusGraph(doc: SchemaDocument, nb: Neighborhood, opts: { folded: Set<string>; previous?: Map<string, { x: number; y: number }>; includeViews?: boolean }): { graph: ElkNode; meta: FocusMeta } {
  const tables = new Map(doc.catalog.tables.map((t) => [t.id, t]));
  const columnsByTable = new Map<string, Column[]>();
  for (const c of doc.catalog.columns) columnsByTable.set(c.table, [...(columnsByTable.get(c.table) ?? []), c]);
  const present = new Set(nb.tables.filter((id) => tables.has(id)));
  const showSchema = new Set([...present].map((id) => tables.get(id)!.schema)).size > 1;
  const meta: FocusMeta = { showSchema, tables: new Map(), edges: new Map() };
  const ports = new Map<string, ElkPort[]>();
  const children: ElkNode[] = [];
  for (const id of present) {
    const t = tables.get(id)!; const cols = columnsByTable.get(id) ?? [];
    const size = tableSize(t, cols, { folded: opts.folded.has(id), showSchema });
    const rowIndex = new Map(size.shownColumns.map((c, i) => [c.name, i]));
    meta.tables.set(id, { ...size, rowIndex });
    ports.set(id, []);
    const prev = opts.previous?.get(id);
    children.push({ id, width: size.width, height: size.height, ...(prev ? { x: prev.x, y: prev.y } : {}), layoutOptions: { 'elk.portConstraints': 'FIXED_POS' }, ports: ports.get(id) });
  }
  // Port on a column row; folded columns anchor on the fold row (last row); missing columns anchor on the header.
  const portFor = (table: string, column: string | undefined, side: 'in' | 'out'): string => {
    const tm = meta.tables.get(table)!; const list = ports.get(table)!;
    const y = anchorY(tm, column);
    const id = `${table}|${column ?? '_'}|${side}`;
    if (!list.some((p) => p.id === id)) list.push({ id, x: side === 'in' ? 0 : tm.width, y, width: 0, height: 0 });
    return id;
  };
  const edges: ElkExtendedEdge[] = [];
  for (const r of nb.relationships) {
    if (!present.has(r.from) || !present.has(r.to)) continue;
    const em: EdgeMeta = { kind: 'fk', from: r.from, to: r.to, fromColumn: r.fromColumns[0], toColumn: r.toColumns[0], rel: r, selfLoop: r.from === r.to };
    meta.edges.set(r.id, em);
    if (em.selfLoop) continue;
    edges.push({ id: r.id, sources: [portFor(r.to, r.toColumns[0], 'out')], targets: [portFor(r.from, r.fromColumns[0], 'in')] });
  }
  for (const j of nb.junctionEdges) {
    if (!present.has(j.left) || !present.has(j.right)) continue;
    const id = `junction:${j.junction}`;
    meta.edges.set(id, { kind: 'junction', from: j.left, to: j.right, selfLoop: false, junction: j.junction });
    edges.push({ id, sources: [portFor(j.left, undefined, 'out')], targets: [portFor(j.right, undefined, 'in')] });
  }
  // A folded partition is drawn as its top root; a table that is itself shown (a partition focus) keeps its own id.
  const roots = partitionRoots(doc.catalog);
  const shown = (id: string) => (present.has(id) ? id : roots.get(id) ?? id);
  if (opts.includeViews) for (const v of doc.catalog.viewDependencies) {
    const view = shown(v.view), ref = shown(v.references);
    if (!present.has(view) || !present.has(ref) || view === ref) continue;
    const id = `view:${view}->${ref}`;
    if (meta.edges.has(id)) continue;
    meta.edges.set(id, { kind: 'view', from: view, to: ref, selfLoop: false });
    edges.push({ id, sources: [portFor(ref, undefined, 'out')], targets: [portFor(view, undefined, 'in')] });
  }
  for (const t of doc.catalog.tables) {
    if (!present.has(t.id)) continue;
    const partitionParent = t.partitionOf ? shown(t.partitionOf) : null;
    const parents = [...(partitionParent ? [[partitionParent, 'partition'] as const] : []), ...t.inherits.map((p) => [p, 'inherit'] as const)];
    for (const [parent, kind] of parents) {
      if (!present.has(parent)) continue;
      const id = `${kind}:${t.id}->${parent}`;
      meta.edges.set(id, { kind, from: t.id, to: parent, selfLoop: false });
      edges.push({ id, sources: [portFor(parent, undefined, 'out')], targets: [portFor(t.id, undefined, 'in')] });
    }
  }
  if (opts.previous?.size) seedNewNodes(children, edges);
  const layoutOptions = { ...BASE_OPTIONS, ...(present.size > WIDE_SCENE ? BOUNDED_LAYERS : {}), ...(opts.previous?.size ? INTERACTIVE : {}) };
  return { graph: { id: 'root', layoutOptions, children, edges }, meta };
}

/** Last-resort graph when buildFocusGraph fails: one header-only box per table and no edges, for the grid fallback. */
export function bareFocusGraph(nb: Neighborhood): { graph: ElkNode; meta: FocusMeta } {
  const meta: FocusMeta = { showSchema: false, tables: new Map(), edges: new Map() };
  for (const id of nb.tables) meta.tables.set(id, { width: MIN_W, height: HEADER_H, shownColumns: [], foldedCount: 0, rowIndex: new Map() });
  return { graph: { id: 'root', layoutOptions: { ...BASE_OPTIONS }, children: nb.tables.map((id) => ({ id, width: MIN_W, height: HEADER_H })), edges: [] }, meta };
}

/**
 * Gives every node without a previous position a hint next to a placed neighbour: one layer left of a table that
 * references it, one layer right of a table it references. Hints spread outward one hop per round, reading only nodes
 * placed in earlier rounds; when several neighbours qualify, the leftmost "parent" slot wins, else the rightmost
 * "child" slot. Unreachable nodes keep no hint. Without this, new nodes all sit at x=0 and the order hints are noise.
 */
function seedNewNodes(children: ElkNode[], edges: ElkExtendedEdge[]): void {
  const byId = new Map(children.map((c) => [c.id, c]));
  const owner = (port: string) => port.slice(0, port.indexOf('|'));
  const links = edges.map((e) => [byId.get(owner(e.sources[0]!)), byId.get(owner(e.targets[0]!))] as const)
    .filter((l): l is readonly [ElkNode, ElkNode] => l[0] !== undefined && l[1] !== undefined && l[0] !== l[1]);
  const placed = new Set(children.filter((c) => c.x !== undefined && c.y !== undefined));
  for (;;) {
    const slots = new Map<ElkNode, { parent?: { x: number; y: number }; child?: { x: number; y: number } }>();
    for (const [source, target] of links) {
      if (placed.has(target) && !placed.has(source)) {
        const x = target.x! - LAYER_GAP - (source.width ?? 0); const s = slots.get(source) ?? {};
        if (!s.parent || x < s.parent.x) s.parent = { x, y: target.y! };
        slots.set(source, s);
      } else if (placed.has(source) && !placed.has(target)) {
        const x = source.x! + (source.width ?? 0) + LAYER_GAP; const s = slots.get(target) ?? {};
        if (!s.child || x > s.child.x) s.child = { x, y: source.y! };
        slots.set(target, s);
      }
    }
    if (!slots.size) return;
    for (const [node, s] of slots) { const p = (s.parent ?? s.child)!; node.x = p.x; node.y = p.y; placed.add(node); }
  }
}

export function applyFocusLayout(result: ElkNode, meta: FocusMeta): FocusScene {
  const nodes = (result.children ?? []).map((c) => ({ id: c.id, x: c.x ?? 0, y: c.y ?? 0, width: c.width ?? 0, height: c.height ?? 0 }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges: FocusScene['edges'] = [];
  for (const e of result.edges ?? []) {
    const em = meta.edges.get(e.id); if (!em) continue;
    const s = e.sections?.[0];
    let points: Array<{ x: number; y: number }>;
    if (s) points = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint];
    else {
      const a = byId.get(em.to), b = byId.get(em.from);
      if (!a || !b) continue;
      points = straight(a, b);
    }
    edges.push({ id: e.id, points, meta: em });
  }
  for (const [id, em] of meta.edges) {
    if (!em.selfLoop) continue;
    const n = byId.get(em.from); const tm = meta.tables.get(em.from); if (!n || !tm) continue;
    const yFrom = n.y + anchorY(tm, em.fromColumn); const yTo = n.y + anchorY(tm, em.toColumn);
    const x = n.x + n.width;
    edges.push({ id, points: [{ x, y: yTo }, { x: x + STUB + 12, y: yTo }, { x: x + STUB + 12, y: yFrom }, { x, y: yFrom }], meta: em });
  }
  return { nodes, edges, bounds: sceneBounds(nodes, edges) };
}

/** Box covering every node and every edge point, plus a margin; no forced origin. */
function sceneBounds(nodes: FocusScene['nodes'], edges: FocusScene['edges']): FocusScene['bounds'] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x: number, y: number) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  for (const n of nodes) { add(n.x, n.y); add(n.x + n.width, n.y + n.height); }
  for (const e of edges) for (const p of e.points) add(p.x, p.y);
  if (x0 === Infinity) return { x: 0, y: 0, width: 1, height: 1 };
  return { x: x0 - BOUNDS_MARGIN, y: y0 - BOUNDS_MARGIN, width: x1 - x0 + 2 * BOUNDS_MARGIN, height: y1 - y0 + 2 * BOUNDS_MARGIN };
}

/** Y offset (within a table box) where an edge for `column` attaches: its row, the fold row when folded, else the header centre. */
export function anchorY(tm: TableMeta, column: string | undefined): number {
  const idx = column !== undefined ? tm.rowIndex.get(column) : undefined;
  if (idx !== undefined) return rowCenterY(idx);
  if (tm.foldedCount && column !== undefined) return rowCenterY(tm.shownColumns.length);
  return HEADER_H / 2;
}
function straight(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) {
  return [{ x: a.x + a.width, y: a.y + a.height / 2 }, { x: b.x, y: b.y + b.height / 2 }];
}
