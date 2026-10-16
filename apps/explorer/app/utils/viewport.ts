export interface Transform { x: number; y: number; k: number }
export interface Rect { x: number; y: number; width: number; height: number }
export const K_MIN = 0.05, K_MAX = 3;
export function zoomAt(t: Transform, sx: number, sy: number, factor: number, min = K_MIN, max = K_MAX): Transform {
  const k = Math.min(max, Math.max(min, t.k * factor)); const r = k / t.k;
  return { k, x: sx - (sx - t.x) * r, y: sy - (sy - t.y) * r };
}
export function fitBounds(b: Rect, w: number, h: number, padding = 40): Transform {
  const raw = Math.min(1, (w - 2 * padding) / Math.max(1, b.width), (h - 2 * padding) / Math.max(1, b.height));
  const k = Math.min(K_MAX, Math.max(K_MIN, raw));
  return { k, x: (w - b.width * k) / 2 - b.x * k, y: (h - b.height * k) / 2 - b.y * k };
}
export function visibleWorldRect(t: Transform, w: number, h: number): Rect { return { x: -t.x / t.k, y: -t.y / t.k, width: w / t.k, height: h / t.k }; }
export function intersects(a: Rect, b: Rect): boolean { return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height; }
export type Lod = 'full' | 'names' | 'blocks';
export function lod(k: number): Lod { return k >= 0.4 ? 'full' : k >= 0.15 ? 'names' : 'blocks'; }
