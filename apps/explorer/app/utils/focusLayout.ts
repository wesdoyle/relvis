import type { Column, Neighborhood, Relationship, SchemaDocument } from '@flowerd/core/browser';
import type { ElkNode, ElkExtendedEdge, ElkPort } from './layoutTypes';
import { tableSize, rowCenterY, STUB, ROW_H } from './geometry';

export interface EdgeMeta { kind: 'fk' | 'junction' | 'view' | 'partition' | 'inherit'; from: string; to: string; fromColumn?: string; toColumn?: string; rel?: Relationship; selfLoop: boolean; junction?: string }
export interface TableMeta { width: number; height: number; shownColumns: Column[]; foldedCount: number; rowIndex: Map<string, number> }
export interface FocusMeta { tables: Map<string, TableMeta>; edges: Map<string, EdgeMeta> }
export interface FocusScene { nodes: Array<{ id: string; x: number; y: number; width: number; height: number }>; edges: Array<{ id: string; points: Array<{ x: number; y: number }>; meta: EdgeMeta }>; bounds: { x: number; y: number; width: number; height: number } }

const BASE_OPTIONS: Record<string, string> = {
  'elk.algorithm': 'layered', 'elk.direction': 'RIGHT', 'elk.edgeRouting': 'ORTHOGONAL',
  'elk.layered.spacing.nodeNodeBetweenLayers': '90', 'elk.spacing.nodeNode': '36', 'elk.spacing.edgeNode': '24', 'elk.spacing.edgeEdge': '12',
  'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX', 'elk.layered.mergeEdges': 'false', 'elk.portAlignment.default': 'CENTER',
};
const INTERACTIVE: Record<string, string> = {
  'elk.layered.cycleBreaking.strategy': 'INTERACTIVE', 'elk.layered.layering.strategy': 'INTERACTIVE',
  'elk.layered.crossingMinimization.strategy': 'INTERACTIVE', 'elk.layered.nodePlacement.strategy': 'INTERACTIVE',
};

export function buildFocusGraph(doc: SchemaDocument, nb: Neighborhood, opts: { folded: Set<string>; previous?: Map<string, { x: number; y: number }>; includeViews?: boolean }): { graph: ElkNode; meta: FocusMeta } {
  const tables = new Map(doc.catalog.tables.map((t) => [t.id, t]));
  const columnsByTable = new Map<string, Column[]>();
  for (const c of doc.catalog.columns) columnsByTable.set(c.table, [...(columnsByTable.get(c.table) ?? []), c]);
  const present = new Set(nb.tables.filter((id) => tables.has(id)));
  const meta: FocusMeta = { tables: new Map(), edges: new Map() };
  const ports = new Map<string, ElkPort[]>();
  const children: ElkNode[] = [];
  for (const id of present) {
    const t = tables.get(id)!; const cols = columnsByTable.get(id) ?? [];
    const size = tableSize(t, cols, { folded: opts.folded.has(id) });
    const rowIndex = new Map(size.shownColumns.map((c, i) => [c.name, i]));
    meta.tables.set(id, { ...size, rowIndex });
    ports.set(id, []);
    const prev = opts.previous?.get(id);
    children.push({ id, width: size.width, height: size.height, ...(prev ? { x: prev.x, y: prev.y } : {}), layoutOptions: { 'elk.portConstraints': 'FIXED_POS' }, ports: ports.get(id) });
  }
  // Port on a column row; folded columns anchor on the fold row (last row); missing columns anchor on the header.
  const portFor = (table: string, column: string | undefined, side: 'in' | 'out'): string => {
    const tm = meta.tables.get(table)!; const list = ports.get(table)!;
    const idx = column !== undefined ? tm.rowIndex.get(column) : undefined;
    const y = idx !== undefined ? rowCenterY(idx) : tm.foldedCount && column !== undefined ? rowCenterY(tm.shownColumns.length) : 17;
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
  if (opts.includeViews) for (const v of doc.catalog.viewDependencies) {
    if (!present.has(v.view) || !present.has(v.references)) continue;
    const id = `view:${v.view}->${v.references}`;
    meta.edges.set(id, { kind: 'view', from: v.view, to: v.references, selfLoop: false });
    edges.push({ id, sources: [portFor(v.references, undefined, 'out')], targets: [portFor(v.view, undefined, 'in')] });
  }
  for (const t of doc.catalog.tables) {
    if (!present.has(t.id)) continue;
    const parents = [...(t.partitionOf ? [[t.partitionOf, 'partition'] as const] : []), ...t.inherits.map((p) => [p, 'inherit'] as const)];
    for (const [parent, kind] of parents) {
      if (!present.has(parent)) continue;
      const id = `${kind}:${t.id}->${parent}`;
      meta.edges.set(id, { kind, from: t.id, to: parent, selfLoop: false });
      edges.push({ id, sources: [portFor(parent, undefined, 'out')], targets: [portFor(t.id, undefined, 'in')] });
    }
  }
  const layoutOptions = { ...BASE_OPTIONS, ...(opts.previous?.size ? INTERACTIVE : {}) };
  return { graph: { id: 'root', layoutOptions, children, edges }, meta };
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
    const yFrom = n.y + (rowCenterYFor(tm, em.fromColumn)); const yTo = n.y + rowCenterYFor(tm, em.toColumn);
    const x = n.x + n.width;
    edges.push({ id, points: [{ x, y: yTo }, { x: x + STUB + 12, y: yTo }, { x: x + STUB + 12, y: yFrom }, { x, y: yFrom }], meta: em });
  }
  const xs = nodes.map((n) => n.x), ys = nodes.map((n) => n.y);
  const x = Math.min(0, ...xs), y = Math.min(0, ...ys);
  const bounds = { x, y, width: Math.max(1, ...nodes.map((n) => n.x + n.width)) - x, height: Math.max(1, ...nodes.map((n) => n.y + n.height)) - y };
  return { nodes, edges, bounds };
}

function rowCenterYFor(tm: TableMeta, column: string | undefined): number {
  const idx = column !== undefined ? tm.rowIndex.get(column) : undefined;
  return idx !== undefined ? rowCenterY(idx) : tm.foldedCount && column !== undefined ? rowCenterY(tm.shownColumns.length) : ROW_H;
}
function straight(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) {
  return [{ x: a.x + a.width, y: a.y + a.height / 2 }, { x: b.x, y: b.y + b.height / 2 }];
}
