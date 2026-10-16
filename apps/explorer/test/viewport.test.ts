import { describe, it, expect } from 'vitest';
import { zoomAt, fitBounds, visibleWorldRect, intersects, lod, readableFitRect, openingRect, K_OPEN, K_NEIGHBOURS } from '../app/utils/viewport';

describe('viewport', () => {
  it('zoomAt keeps the point under the cursor fixed', () => {
    const t = { x: 10, y: 20, k: 1 };
    const t2 = zoomAt(t, 100, 100, 2);
    // world point under (100,100) before: ((100-10)/1, (100-20)/1) = (90, 80); after it must map back to (100,100)
    expect(90 * t2.k + t2.x).toBeCloseTo(100); expect(80 * t2.k + t2.y).toBeCloseTo(100);
  });
  it('zoomAt clamps', () => { expect(zoomAt({ x: 0, y: 0, k: 2.9 }, 0, 0, 2).k).toBe(3); expect(zoomAt({ x: 0, y: 0, k: 0.06 }, 0, 0, 0.5).k).toBe(0.05); });
  it('fitBounds centres and never exceeds k=1', () => {
    const t = fitBounds({ x: 0, y: 0, width: 200, height: 100 }, 1000, 1000, 0);
    expect(t.k).toBe(1); expect(t.x).toBe(400); expect(t.y).toBe(450);
    expect(fitBounds({ x: 0, y: 0, width: 4000, height: 1000 }, 1000, 500, 0).k).toBe(0.25);
  });
  it('fitBounds clamps k when the viewport is smaller than 2x padding', () => {
    const t = fitBounds({ x: 0, y: 0, width: 200, height: 100 }, 50, 50, 40);
    expect(t.k).toBe(0.05);
    expect(Number.isFinite(t.x) && Number.isFinite(t.y)).toBe(true);
  });
  it('visibleWorldRect and intersects', () => {
    const r = visibleWorldRect({ x: -100, y: -50, k: 2 }, 400, 200);
    expect(r).toEqual({ x: 50, y: 25, width: 200, height: 100 });
    expect(intersects(r, { x: 240, y: 120, width: 20, height: 20 })).toBe(true);
    expect(intersects(r, { x: 260, y: 120, width: 20, height: 20 })).toBe(false);
  });
  it('lod thresholds', () => { expect(lod(0.4)).toBe('full'); expect(lod(0.39)).toBe('names'); expect(lod(0.15)).toBe('names'); expect(lod(0.149)).toBe('blocks'); });
});

describe('readableFitRect', () => {
  const view = { w: 1180, h: 820 };
  it('returns the scene bounds when the whole scene fits at a readable scale', () => {
    const b = { x: 0, y: 0, width: 1500, height: 900 };
    expect(readableFitRect(b, { x: 600, y: 0, width: 200, height: 300 }, view.w, view.h)).toEqual(b);
  });
  it('for a scene too large to read, returns a window around the focus that fits at the full-detail scale', () => {
    const b = { x: -24, y: -24, width: 1450, height: 10280 };
    const focus = { x: 0, y: 4800, width: 230, height: 300 };
    const r = readableFitRect(b, focus, view.w, view.h);
    expect(lod(fitBounds(r, view.w, view.h).k)).toBe('full');
    // window stays inside the scene and contains the focus table
    expect(r.x).toBeGreaterThanOrEqual(b.x); expect(r.y).toBeGreaterThanOrEqual(b.y);
    expect(r.x + r.width).toBeLessThanOrEqual(b.x + b.width + 1e-6); expect(r.y + r.height).toBeLessThanOrEqual(b.y + b.height + 1e-6);
    expect(r.x).toBeLessThanOrEqual(focus.x); expect(r.y).toBeLessThanOrEqual(focus.y); expect(r.y + r.height).toBeGreaterThanOrEqual(focus.y + focus.height);
  });
  it('stays at the full-detail scale for fractional canvas sizes', () => {
    const b = { x: -24, y: -24, width: 1450, height: 10280 };
    const focus = { x: 0, y: 4800, width: 230, height: 300 };
    for (const h of [899.4, 899.65, 733.3]) expect(lod(fitBounds(readableFitRect(b, focus, 1180, h), 1180, h).k)).toBe('full');
  });
  it('with the opening scale, a scene that does not fit at it opens at that scale on the focus, clamped to the scene', () => {
    const b = { x: 0, y: 0, width: 2400, height: 1600 };
    const focus = { x: 2200, y: 700, width: 200, height: 200 };
    const r = readableFitRect(b, focus, view.w, view.h, K_OPEN);
    expect(fitBounds(r, view.w, view.h).k).toBeCloseTo(K_OPEN, 4);
    expect(r.x + r.width).toBeCloseTo(b.x + b.width, 4); // clamped at the right edge, focus inside
    expect(r.x).toBeLessThanOrEqual(focus.x); expect(r.y).toBeLessThanOrEqual(focus.y); expect(r.y + r.height).toBeGreaterThanOrEqual(focus.y + focus.height);
  });
  it('with the opening scale, a scene that fits at it or larger opens on the whole scene (never above 100%)', () => {
    const b = { x: 0, y: 0, width: 600, height: 400 };
    const r = readableFitRect(b, { x: 0, y: 0, width: 200, height: 200 }, view.w, view.h, K_OPEN);
    expect(r).toEqual(b);
    expect(fitBounds(r, view.w, view.h).k).toBe(1);
  });
});

describe('openingRect', () => {
  const view = { w: 1180, h: 820 };
  const b = { x: 0, y: 0, width: 4000, height: 3000 };
  const focus = { x: 1800, y: 1400, width: 240, height: 300 };
  it('opens on the focus and its direct neighbours when they fit at 60% or larger', () => {
    const nbs = [{ x: 1400, y: 1300, width: 240, height: 200 }, { x: 2200, y: 1500, width: 240, height: 300 }];
    const r = openingRect(b, focus, nbs, view.w, view.h);
    expect(r).toEqual({ x: 1400, y: 1300, width: 1040, height: 500 });
    expect(fitBounds(r, view.w, view.h).k).toBeGreaterThanOrEqual(K_NEIGHBOURS);
  });
  it('caps at 100% when the neighbourhood is small', () => {
    expect(fitBounds(openingRect(b, focus, [], view.w, view.h), view.w, view.h).k).toBe(1);
  });
  it('falls back to an 85% window on the focus, clamped to the scene, when the neighbours are too spread out', () => {
    const nbs = [{ x: 0, y: 0, width: 240, height: 200 }, { x: 3700, y: 2700, width: 240, height: 300 }];
    const r = openingRect(b, focus, nbs, view.w, view.h);
    expect(fitBounds(r, view.w, view.h).k).toBeCloseTo(K_OPEN, 4);
    expect(r.x).toBeLessThanOrEqual(focus.x); expect(r.x + r.width).toBeGreaterThanOrEqual(focus.x + focus.width);
  });
});
