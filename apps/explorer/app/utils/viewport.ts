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
export const K_READABLE = 0.4; // the 'full' level-of-detail threshold
/**
 * The scale a focus view opens at when its focus and direct neighbours do not fit at K_NEIGHBOURS: comfortably readable
 * text, separate from the level-of-detail threshold (K_READABLE draws the full boxes, but at 40-55% their text is a few
 * pixels high).
 */
export const K_OPEN = 0.85;
/** The lowest scale at which a focus view opens showing the focus table with all its direct neighbours. */
export const K_NEIGHBOURS = 0.6;
const union = (rs: Rect[]): Rect => {
  const x0 = Math.min(...rs.map((r) => r.x)), y0 = Math.min(...rs.map((r) => r.y));
  const x1 = Math.max(...rs.map((r) => r.x + r.width)), y1 = Math.max(...rs.map((r) => r.y + r.height));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
};
/**
 * The rectangle a focus view opens on: the focus table and its direct (1-hop) neighbours when they fit at K_NEIGHBOURS or
 * larger (fitBounds caps the scale at 1), else a K_OPEN window centred on the focus table and clamped to the scene (or the
 * whole scene when it fits at K_OPEN).
 */
export function openingRect(bounds: Rect, focus: Rect, neighbours: Rect[], w: number, h: number, padding = 40): Rect {
  const near = union([focus, ...neighbours]);
  if (fitBounds(near, w, h, padding).k >= K_NEIGHBOURS) return near;
  return readableFitRect(bounds, focus, w, h, K_OPEN, padding);
}

/**
 * The rectangle to fit when a scene is shown, so that it opens at `min(1, max(fit, k))`. If the whole scene fits at
 * scale `k` or larger, that is the scene bounds. Otherwise a window the size of the viewport at `k`, placed around the
 * focus table and clamped inside the scene, so the focus and its nearest neighbours are legible; fitting the whole scene
 * stays available on request.
 */
export function readableFitRect(bounds: Rect, focus: Rect, w: number, h: number, k = K_READABLE, padding = 40): Rect {
  if (fitBounds(bounds, w, h, padding).k >= k) return bounds;
  // A hair smaller than the exact window, so floating-point rounding in fitBounds cannot land just under k.
  const kr = k * (1 + 1e-6);
  const width = Math.min(bounds.width, (w - 2 * padding) / kr), height = Math.min(bounds.height, (h - 2 * padding) / kr);
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const cx = clamp(focus.x + focus.width / 2, bounds.x + width / 2, bounds.x + bounds.width - width / 2);
  const cy = clamp(focus.y + focus.height / 2, bounds.y + height / 2, bounds.y + bounds.height - height / 2);
  return { x: cx - width / 2, y: cy - height / 2, width, height };
}
