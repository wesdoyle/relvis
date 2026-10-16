import { zoomAt, fitBounds, visibleWorldRect, intersects, lod, type Transform, type Rect } from '~/utils/viewport';

export function useCanvas(el: Ref<HTMLElement | null>) {
  const transform = ref<Transform>({ x: 0, y: 0, k: 1 });
  const size = ref({ w: 1, h: 1 });
  const animating = ref(false);
  let ro: ResizeObserver | null = null;
  onMounted(() => { ro = new ResizeObserver(([e]) => { if (e) size.value = { w: e.contentRect.width, h: e.contentRect.height }; }); if (el.value) ro.observe(el.value); });
  onBeforeUnmount(() => ro?.disconnect());

  function animateTo(target: Transform, ms = 250) {
    const from = { ...transform.value }; const t0 = performance.now(); animating.value = true;
    const step = (now: number) => { const p = Math.min(1, (now - t0) / ms); const e = 1 - Math.pow(1 - p, 3); transform.value = { x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e, k: from.k + (target.k - from.k) * e }; if (p < 1) requestAnimationFrame(step); else animating.value = false; };
    requestAnimationFrame(step);
  }
  function fit(bounds: Rect, animate = true) { const t = fitBounds(bounds, size.value.w, size.value.h); if (animate) animateTo(t); else transform.value = t; }
  function zoomBy(factor: number) { transform.value = zoomAt(transform.value, size.value.w / 2, size.value.h / 2, factor); }
  function onWheel(e: WheelEvent) {
    e.preventDefault();
    const rect = el.value!.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) transform.value = zoomAt(transform.value, e.clientX - rect.left, e.clientY - rect.top, Math.exp(-e.deltaY * 0.01));
    else transform.value = { ...transform.value, x: transform.value.x - e.deltaX, y: transform.value.y - e.deltaY };
  }
  let drag: { sx: number; sy: number; ox: number; oy: number; moved: boolean } | null = null;
  function onPointerDown(e: PointerEvent) { if (e.button !== 0) return; drag = { sx: e.clientX, sy: e.clientY, ox: transform.value.x, oy: transform.value.y, moved: false }; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); }
  function onPointerMove(e: PointerEvent) { if (!drag) return; const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy; if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true; transform.value = { ...transform.value, x: drag.ox + dx, y: drag.oy + dy }; }
  function onPointerUp(): boolean { const moved = drag?.moved ?? false; drag = null; return moved; }
  const visible = computed(() => visibleWorldRect(transform.value, size.value.w, size.value.h));
  const isVisible = (box: Rect) => intersects(visible.value, box);
  const level = computed(() => lod(transform.value.k));
  return { transform, size, fit, zoomBy, onWheel, onPointerDown, onPointerMove, onPointerUp, isVisible, lod: level, animating };
}
