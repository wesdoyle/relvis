import type { EdgeMeta } from './focusLayout';
export type Mark = 'crow' | 'crow-optional' | 'crow-mandatory' | 'bar' | 'bar-optional' | 'none' | 'triangle';
export type Dir = 'E' | 'W' | 'N' | 'S';

export function endMarks(meta: EdgeMeta): { atFrom: Mark; atTo: Mark } {
  switch (meta.kind) {
    case 'fk': {
      const r = meta.rel!;
      const atFrom: Mark = r.fromCardinality === 'many' ? (r.fromOptional ? 'crow-optional' : 'crow-mandatory') : r.fromOptional ? 'bar-optional' : 'bar';
      return { atFrom, atTo: 'bar' };
    }
    case 'junction': return { atFrom: 'crow', atTo: 'crow' };
    case 'view': return { atFrom: 'none', atTo: 'none' };
    case 'partition': case 'inherit': return { atFrom: 'none', atTo: 'triangle' };
  }
}

export function segmentDir(a: { x: number; y: number }, b: { x: number; y: number }): Dir {
  return Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? (b.x >= a.x ? 'E' : 'W') : (b.y >= a.y ? 'S' : 'N');
}

/** Glyph drawn at the node border (origin), with the edge arriving from direction `dir` means the node lies toward `dir`. */
export function markPath(mark: Mark, dir: Dir): string {
  if (mark === 'none') return '';
  // Build in canonical orientation (node to the East: edge comes from the West along -x), then rotate.
  const L = 12, H = 6;
  const parts: string[] = [];
  const crow = `M${-L} 0 L0 ${-H} M${-L} 0 L0 0 M${-L} 0 L0 ${H}`;
  const bar = (x: number) => `M${x} ${-H} L${x} ${H}`;
  const circle = (x: number) => `M${x - 3} 0 a3 3 0 1 0 6 0 a3 3 0 1 0 -6 0`;
  switch (mark) {
    case 'crow': parts.push(crow); break;
    case 'crow-mandatory': parts.push(crow, bar(-L - 4)); break;
    case 'crow-optional': parts.push(crow, circle(-L - 5)); break;
    case 'bar': parts.push(bar(-6)); break;
    case 'bar-optional': parts.push(bar(-6), circle(-L - 2)); break;
    case 'triangle': parts.push(`M0 0 L${-L} ${-H} L${-L} ${H} Z`); break;
  }
  const d = parts.join(' ');
  void dir; // rotation is applied by the caller via MARK_ROTATION
  return d;
}

export function edgeD(points: Array<{ x: number; y: number }>, radius = 6): string {
  if (points.length < 2) return '';
  let d = `M${points[0]!.x} ${points[0]!.y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i - 1]!, c = points[i]!, n = points[i + 1]!;
    const r = Math.min(radius, Math.hypot(c.x - p.x, c.y - p.y) / 2, Math.hypot(n.x - c.x, n.y - c.y) / 2);
    const inX = c.x - Math.sign(c.x - p.x) * r, inY = c.y - Math.sign(c.y - p.y) * r;
    const outX = c.x + Math.sign(n.x - c.x) * r, outY = c.y + Math.sign(n.y - c.y) * r;
    d += ` L${inX} ${inY} Q${c.x} ${c.y} ${outX} ${outY}`;
  }
  const last = points[points.length - 1]!;
  return `${d} L${last.x} ${last.y}`;
}
export const MARK_ROTATION: Record<Dir, number> = { E: 0, W: 180, S: 90, N: -90 };

/** Cleanup-candidate badge (a small ghost), shared by map tiles and table boxes. */
export const GHOST_PATH = 'M0 9V4a4 4 0 0 1 8 0v5l-1.33-1.2L5.33 9 4 7.8 2.67 9 1.33 7.8Z';
/** 10x10 kind glyphs for relations that are not plain tables (views, partitions, foreign tables). */
export const KIND_PATHS: Record<string, string> = {
  view: 'M5 0.5 L9.5 5 L5 9.5 L0.5 5 Z',
  materialized_view: 'M5 0.5 L9.5 5 L5 9.5 L0.5 5 Z M5 3 L7 5 L5 7 L3 5 Z',
  partitioned: 'M0.5 0.5 H9.5 V9.5 H0.5 Z M0.5 3.8 H9.5 M0.5 6.6 H9.5',
  partition: 'M0.5 0.5 H9.5 V9.5 H0.5 Z M3 3 H7 V7 H3 Z',
  foreign: 'M1 3 H9 M7 1 L9 3 L7 5 M9 7 H1 M3 5 L1 7 L3 9',
};
