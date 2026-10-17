import { fitLabel } from './mapLayout';

/** A cluster as the overview labeller sees it: world rectangle, label text, and priority (larger clusters win). */
export interface LabelInput { id: string; x: number; y: number; width: number; height: number; name: string; schema: string | null; priority: number }
/** A placed label: font size in screen pixels, the schema line (or null) and the name line as drawn. */
export interface PlacedLabel { id: string; px: number; schema: string | null; name: string }
export type Measure = (text: string, px: number) => number;

/** Text width estimate for Inter at weight 650: 0.6 em per character. Used where no canvas is available (tests, SSR). */
export const estimateWidth: Measure = (text, px) => text.length * px * 0.6;

/** The scale in 2% steps: labels are placed (and cached) per step, so a zoom re-places them a few times, not every frame. */
export function quantiseScale(k: number): number { return Math.pow(1.02, Math.round(Math.log(k) / Math.log(1.02))); }

const MAX_PX = 13, MIN_PX = 9, PAD = 3, MIN_CHARS = 5;
type Box = { x0: number; y0: number; x1: number; y1: number };
const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/**
 * Overview labels for the zoomed-out map (spec 10 level of detail), with collision handling in screen space. Labels are
 * placed largest cluster first, centred on their cluster, each at most a little over twice its cluster's on-screen
 * width and never so wide that a neighbour in the same text band loses room for its shortest label. A label that would
 * overlap one already placed tries, in order: dropping its schema line, a smaller font (13, 11, 9px), then shortening
 * its name with a middle ellipsis (keeping both ends, down to 5 characters; more characters at a smaller size are
 * preferred to fewer at a larger one). If none of these clear it, it is drawn at
 * its smallest variant fitted to its own cluster's width: every cluster keeps a visible label.
 */
export function placeOverviewLabels(clusters: LabelInput[], k: number, measure: Measure = estimateWidth): PlacedLabel[] {
  const order = [...clusters].sort((a, b) => b.priority - a.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const centre = (c: LabelInput) => ({ x: (c.x + c.width / 2) * k, y: (c.y + c.height / 2) * k });
  const minHalf = measure('x'.repeat(MIN_CHARS), MIN_PX) / 2 + PAD;
  const bandH = MAX_PX * 2.1 + PAD;
  const placed: Box[] = []; const out = new Map<string, PlacedLabel>();
  for (const c of order) {
    const { x: cx, y: cy } = centre(c); const w = c.width * k;
    // Room: at most a little over twice the cluster's width. Towards a neighbour in the same text band, it may use what
    // the neighbour's whole name does not need, and at least half the distance between them (larger clusters are
    // placed first, so without this they would leave their neighbours only an ellipsis).
    let half = 1.1 * w;
    for (const o of clusters) {
      if (o === c) continue;
      const p = centre(o); const dist = Math.abs(p.x - cx);
      if (Math.abs(p.y - cy) >= bandH) continue;
      const need = Math.max(minHalf, Math.min(1.1 * o.width * k, measure(o.name, MAX_PX) / 2) + PAD);
      half = Math.min(half, Math.max(dist / 2, dist - need) - PAD);
    }
    const maxW = Math.max(2 * half, w, measure('x'.repeat(MIN_CHARS), MIN_PX));
    const box = (l: PlacedLabel): Box => {
      const lineW = Math.max(measure(l.name, l.px), l.schema ? measure(l.schema, l.px * 0.85) : 0);
      const h = l.px * (l.schema ? 2.1 : 1.2);
      return { x0: cx - lineW / 2 - PAD, x1: cx + lineW / 2 + PAD, y0: cy - h / 2 - PAD / 2, y1: cy + h / 2 + PAD / 2 };
    };
    // The longest name that fits `limit` at `px` (middle ellipsis), never shorter than MIN_CHARS.
    const fit = (limit: number, px: number) => {
      let n = c.name.length;
      while (n > MIN_CHARS && measure(fitLabel(c.name, n), px) > limit) n--;
      return fitLabel(c.name, n);
    };
    const sizes = [MAX_PX, 11, MIN_PX];
    const variants: PlacedLabel[] = [];
    // Whole (as far as the room allows) first, with then without the schema line, at decreasing sizes; then shorter names.
    for (const px of sizes) {
      const name = fit(maxW, px);
      if (c.schema) variants.push({ id: c.id, px, schema: c.schema, name });
      variants.push({ id: c.id, px, schema: null, name });
    }
    // Shorter names: more characters first, and for each length the largest size that has room for it.
    for (let n = fit(maxW, MIN_PX).length - 1; n >= MIN_CHARS; n--) for (const px of sizes) if (n < fit(maxW, px).length) variants.push({ id: c.id, px, schema: null, name: fitLabel(c.name, n) });
    const chosen = variants.find((v) => !placed.some((p) => overlaps(p, box(v)))) ?? { id: c.id, px: MIN_PX, schema: null, name: fit(Math.max(w, 2 * minHalf), MIN_PX) };
    placed.push(box(chosen)); out.set(c.id, chosen);
  }
  return clusters.map((c) => out.get(c.id)!);
}
