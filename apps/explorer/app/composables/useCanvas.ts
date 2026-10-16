import { zoomAt, fitBounds, visibleWorldRect, intersects, lod, type Transform, type Rect } from '~/utils/viewport';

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

  function cancelAnimation() { if (raf) { cancelAnimationFrame(raf); raf = 0; } }
  function animateTo(target: Transform, ms = 250) {
    cancelAnimation();
    const from = { ...transform.value }; const t0 = performance.now();
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / ms); const e = 1 - Math.pow(1 - p, 3);
      transform.value = { x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e, k: from.k + (target.k - from.k) * e };
      raf = p < 1 ? requestAnimationFrame(step) : 0;
    };
    raf = requestAnimationFrame(step);
  }
  function fit(bounds: Rect, animate = true) {
    if (!ready.value) { pendingFit = { bounds, animate }; return; }
    const t = fitBounds(bounds, size.value.w, size.value.h);
    if (animate) animateTo(t); else { cancelAnimation(); transform.value = t; }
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
  let drag: { id: number; sx: number; sy: number; ox: number; oy: number; moved: boolean } | null = null;
  function clearDrag() { drag = null; }
  function onPointerDown(e: PointerEvent) {
    if (e.button !== 0) return;
    if ((e.target as Element).closest(NON_BACKGROUND)) return;
    cancelAnimation();
    drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: transform.value.x, oy: transform.value.y, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function onPointerMove(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    if (drag.moved) transform.value = { ...transform.value, x: drag.ox + dx, y: drag.oy + dy };
  }
  /** Returns true when the press was a background click (a drag record existed and it did not move). */
  function onPointerUp(e: PointerEvent): boolean {
    if (!drag || e.pointerId !== drag.id) return false;
    const click = !drag.moved;
    drag = null;
    const target = e.currentTarget as HTMLElement | null;
    if (target?.hasPointerCapture?.(e.pointerId)) target.releasePointerCapture(e.pointerId);
    return click;
  }
  const visible = computed(() => visibleWorldRect(transform.value, size.value.w, size.value.h));
  const isVisible = (box: Rect) => intersects(visible.value, box);
  const level = computed(() => lod(transform.value.k));
  return { transform, size, ready, fit, zoomBy, onWheel, onPointerDown, onPointerMove, onPointerUp, onPointerCancel: clearDrag, onLostCapture: clearDrag, isVisible, lod: level };
}
