import type { Ref } from 'vue';
import type { Rect } from './viewport';
import type { StatusCounts } from './statusCounts';

export type Direction = 'left' | 'right' | 'up' | 'down';
/**
 * A keyboard-navigable item as a world rectangle. Tables (the default kind) have the table id; map cluster headers have
 * kind 'cluster' and the id `cluster:<cluster id>` (see `clusterNavId`).
 */
export interface NavNode { id: string; x: number; y: number; width: number; height: number; kind?: 'table' | 'cluster' }
export const CLUSTER_NAV_PREFIX = 'cluster:';
export const clusterNavId = (clusterId: string) => CLUSTER_NAV_PREFIX + clusterId;
/** What keyboard navigation moves among in a view: node rectangles in world coordinates, and the scene bounds. */
export interface NavScene { nodes: NavNode[]; bounds: Rect }
/**
 * The contract the page's keyboard handling relies on, as a canvas view exposes it (`defineExpose({ ... } satisfies
 * NavigableViewExpose)`). Through a template ref the refs are unwrapped, which is `NavigableView`.
 */
export interface NavigableViewExpose {
  navScene: Readonly<Ref<NavScene | null>>;
  /** Fits the whole scene. */
  fit: () => void;
  /** Pans so the world point is in the middle of the viewport; resolves when the pan has finished. */
  centerOn: (x: number, y: number, animate?: boolean) => Promise<void>;
  visibleRect: Readonly<Ref<Rect>>;
  /** What the status strip reports for this view (null while it is laid out). */
  counts: Readonly<Ref<StatusCounts | null>>;
  /** The world rectangle of a table drawn anywhere in the view, including outside a framed cluster (map only). */
  tableRect?: (id: string) => Rect | null;
}
export interface NavigableView { navScene: NavScene | null; fit: () => void; centerOn: (x: number, y: number, animate?: boolean) => Promise<void>; visibleRect: Rect; counts: StatusCounts | null; tableRect?: (id: string) => Rect | null }

/**
 * The node to move to from `currentId` in direction `dir`. Each candidate is measured at its point nearest the current
 * node's centre (for same-sized nodes in a grid, effectively its centre; for a wide cluster header, the part of it above
 * or below the current tile). Among candidates whose point lies in the 90° cone opening that way, the one with the
 * smallest distance along the direction plus twice the perpendicular offset wins, so a node in line beats a slightly
 * nearer one off to the side. Null when none qualifies.
 */
export function nextInDirection(nodes: NavNode[], currentId: string, dir: Direction): string | null {
  const cur = nodes.find((n) => n.id === currentId); if (!cur) return null;
  const cx = cur.x + cur.width / 2, cy = cur.y + cur.height / 2;
  let best: { id: string; d: number } | null = null;
  for (const n of nodes) {
    if (n.id === currentId) continue;
    const dx = Math.min(n.x + n.width, Math.max(n.x, cx)) - cx, dy = Math.min(n.y + n.height, Math.max(n.y, cy)) - cy;
    const along = dir === 'right' ? dx : dir === 'left' ? -dx : dir === 'down' ? dy : -dy;
    const perp = dir === 'left' || dir === 'right' ? Math.abs(dy) : Math.abs(dx);
    if (along <= 0 || perp > along) continue;
    const d = along + 2 * perp;
    if (!best || d < best.d) best = { id: n.id, d };
  }
  return best?.id ?? null;
}

/** The node whose centre is nearest the point: where arrow navigation starts when nothing is selected. */
export function nearestTo(nodes: NavNode[], x: number, y: number): string | null {
  let best: { id: string; d: number } | null = null;
  for (const n of nodes) {
    const d = Math.hypot(n.x + n.width / 2 - x, n.y + n.height / 2 - y);
    if (!best || d < best.d) best = { id: n.id, d };
  }
  return best?.id ?? null;
}
