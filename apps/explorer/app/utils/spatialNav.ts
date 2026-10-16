export type Direction = 'left' | 'right' | 'up' | 'down';
export interface NavNode { id: string; x: number; y: number; width: number; height: number }

/**
 * The node to move to from `currentId` in direction `dir`: among nodes whose centre lies in the 90° cone opening that
 * way from the current node's centre, the one with the smallest distance along the direction plus twice the
 * perpendicular offset, so a node in line wins over a slightly nearer one off to the side. Null when none qualifies.
 */
export function nextInDirection(nodes: NavNode[], currentId: string, dir: Direction): string | null {
  const cur = nodes.find((n) => n.id === currentId); if (!cur) return null;
  const cx = cur.x + cur.width / 2, cy = cur.y + cur.height / 2;
  let best: { id: string; d: number } | null = null;
  for (const n of nodes) {
    if (n.id === currentId) continue;
    const dx = n.x + n.width / 2 - cx, dy = n.y + n.height / 2 - cy;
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
