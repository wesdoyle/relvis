import { zoomAt, fitBounds, visibleWorldRect, intersects, lod, type Transform, type Rect } from '~/utils/viewport';
import { prefersReducedMotion } from '~/utils/motion';

/** Duration of animated fits and pans, and of focus layout transitions, in milliseconds. */
export const ANIMATION_MS = 250;
const NON_BACKGROUND = '[data-table],[data-cluster],[data-edge],[data-node]';

export function useCanvas(el: Ref<HTMLElement | null>) {
  const transform = ref<Transform>({ x: 0, y: 0, k: 1 });
  const size = ref({ w: 1, h: 1 });
  const ready = ref(false);
  let pendingFit: { bounds: Rect; animate: boolean } | null = null;
  let ro: ResizeObserver | null = null;
  let raf = 0;

  function setSize(w: number, h: number) {
    if (w <= 0 || h <= 0) return;
    size.value = { w, h };
    if (!ready.value) {
      ready.value = true;
      if (pendingFit) { const p = pendingFit; pendingFit = null; fit(p.bounds, p.animate); }
    }
  }
  onMounted(() => {
    if (el.value) { const r = el.value.getBoundingClientRect(); setSize(r.width, r.height); }
    ro = new ResizeObserver(([e]) => { if (e) setSize(e.contentRect.width, e.contentRect.height); });
    if (el.value) ro.observe(el.value);
  });
  onBeforeUnmount(() => { ro?.disconnect(); cancelAnimation(); });

  // Resolves the promise of the running animation; called when it finishes or is cancelled (superseded, a pan, unmount).
  let settle: (() => void) | null = null;
  function cancelAnimation() {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    const s = settle; settle = null; s?.();
  }
  function animateTo(target: Transform, ms = ANIMATION_MS): Promise<void> {
    cancelAnimation();
    if (prefersReducedMotion()) { transform.value = { ...target }; return Promise.resolve(); }
    const from = { ...transform.value }; const t0 = performance.now();
    const done = new Promise<void>((resolve) => { settle = resolve; });
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / ms); const e = 1 - Math.pow(1 - p, 3);
      transform.value = { x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e, k: from.k + (target.k - from.k) * e };
      if (p < 1) raf = requestAnimationFrame(step);
      else { raf = 0; const s = settle; settle = null; s?.(); }
    };
    raf = requestAnimationFrame(step);
    return done;
  }
  function fit(bounds: Rect, animate = true) {
    if (!ready.value) { pendingFit = { bounds, animate }; return; }
    const t = fitBounds(bounds, size.value.w, size.value.h);
    if (animate) void animateTo(t); else { cancelAnimation(); transform.value = t; }
  }
  /**
   * Pans so the world point (x, y) is at the middle of the viewport, keeping the scale. Resolves when the pan has
   * finished (at once without animation; early if the animation is cancelled).
   */
  function centerOn(x: number, y: number, animate = true): Promise<void> {
    const k = transform.value.k;
    const t = { k, x: size.value.w / 2 - x * k, y: size.value.h / 2 - y * k };
    if (animate) return animateTo(t);
    cancelAnimation(); transform.value = t; return Promise.resolve();
  }
  function zoomBy(factor: number) { cancelAnimation(); transform.value = zoomAt(transform.value, size.value.w / 2, size.value.h / 2, factor); }
  function onWheel(e: WheelEvent) {
    e.preventDefault();
    cancelAnimation();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? size.value.h : 1;
    const dx = e.deltaX * unit, dy = e.deltaY * unit;
    const rect = el.value!.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) transform.value = zoomAt(transform.value, e.clientX - rect.left, e.clientY - rect.top, Math.exp(-dy * 0.01));
    else transform.value = { ...transform.value, x: transform.value.x - dx, y: transform.value.y - dy };
  }
  // A press anywhere (background or node) may become a pan. It becomes one only after moving 3px: then the canvas
  // takes pointer capture and pans, and the click the browser sends after the release is swallowed so a drag that
  // started on a node does not also select it. A press that never moves is left alone, so node clicks still select.
  let drag: { id: number; sx: number; sy: number; ox: number; oy: number; moved: boolean; background: boolean } | null = null;
  let swallowTimer: ReturnType<typeof setTimeout> | null = null;
  const swallowClick = (e: MouseEvent) => { e.stopPropagation(); e.preventDefault(); stopSwallowing(); };
  function stopSwallowing() {
    el.value?.removeEventListener('click', swallowClick, true);
    if (swallowTimer) { clearTimeout(swallowTimer); swallowTimer = null; }
  }
  function swallowNextClick() {
    stopSwallowing();
    el.value?.addEventListener('click', swallowClick, true);
    // The click follows pointerup in the same task; drop the listener if none arrives (release outside the canvas).
    swallowTimer = setTimeout(stopSwallowing, 0);
  }
  onBeforeUnmount(stopSwallowing);
  function clearDrag() { drag = null; }
  function onPointerDown(e: PointerEvent) {
    if (e.button !== 0) return;
    stopSwallowing();
    const background = !(e.target as Element).closest(NON_BACKGROUND);
    if (background) cancelAnimation();
    drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: transform.value.x, oy: transform.value.y, moved: false, background };
  }
  function onPointerMove(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.id) return;
    // The release happened outside the canvas (no pointerup reached us): end the drag instead of panning on hover.
    if ((e.buttons & 1) === 0) { clearDrag(); return; }
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 3) {
      drag.moved = true;
      cancelAnimation();
      el.value?.setPointerCapture(e.pointerId);
    }
    if (drag.moved) transform.value = { ...transform.value, x: drag.ox + dx, y: drag.oy + dy };
  }
  /** Returns true when the press was a background click (it started on the background and did not move). */
  function onPointerUp(e: PointerEvent): boolean {
    if (!drag || e.pointerId !== drag.id) return false;
    const { moved, background } = drag;
    drag = null;
    if (moved) swallowNextClick();
    if (el.value?.hasPointerCapture?.(e.pointerId)) el.value.releasePointerCapture(e.pointerId);
    return background && !moved;
  }
  const visible = computed(() => visibleWorldRect(transform.value, size.value.w, size.value.h));
  const isVisible = (box: Rect) => intersects(visible.value, box);
  const level = computed(() => lod(transform.value.k));
  return { transform, size, ready, fit, centerOn, visibleRect: visible, zoomBy, onWheel, onPointerDown, onPointerMove, onPointerUp, onPointerCancel: clearDrag, onLostCapture: clearDrag, isVisible, lod: level };
}
