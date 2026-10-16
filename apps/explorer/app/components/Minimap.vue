<script setup lang="ts">
import type { Rect } from '~/utils/viewport';
/** A 160×100 overview of the scene in the canvas corner: node rectangles, the visible area, click to jump there. */
const props = defineProps<{ bounds: Rect; nodes: Rect[]; viewport: Rect }>();
const emit = defineEmits<{ jump: [x: number, y: number] }>();
const W = 160, H = 100, PAD = 4;
const k = computed(() => Math.min((W - 2 * PAD) / Math.max(1, props.bounds.width), (H - 2 * PAD) / Math.max(1, props.bounds.height)));
// The scene is centred in the box when its shape differs from the minimap's.
const ox = computed(() => (W - props.bounds.width * k.value) / 2), oy = computed(() => (H - props.bounds.height * k.value) / 2);
const r2 = (v: number) => Math.round(v * 100) / 100;
const tx = (x: number) => r2(ox.value + (x - props.bounds.x) * k.value), ty = (y: number) => r2(oy.value + (y - props.bounds.y) * k.value);
const len = (v: number, min: number) => r2(Math.max(min, v * k.value));
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
// A click in the margin around the scene jumps to the nearest point of the scene, never into empty space beyond it.
function click(e: MouseEvent) {
  const r = (e.currentTarget as SVGElement).getBoundingClientRect(); const b = props.bounds;
  emit('jump', clamp(b.x + (e.clientX - r.left - ox.value) / k.value, b.x, b.x + b.width), clamp(b.y + (e.clientY - r.top - oy.value) / k.value, b.y, b.y + b.height));
}
</script>
<template>
  <svg class="minimap" :width="W" :height="H" :viewBox="`0 0 ${W} ${H}`" aria-hidden="true" data-minimap @click="click" @pointerdown.stop @wheel.prevent>
    <rect v-for="(n, i) in nodes" :key="i" class="node" :x="tx(n.x)" :y="ty(n.y)" :width="len(n.width, 1)" :height="len(n.height, 1)" />
    <rect class="view" :x="tx(viewport.x)" :y="ty(viewport.y)" :width="len(viewport.width, 3)" :height="len(viewport.height, 3)" />
  </svg>
</template>
<style scoped>
.minimap { position: absolute; right: 12px; bottom: 12px; z-index: 2; background: var(--surface); border: 1px solid var(--border); border-radius: 6px; cursor: pointer; overflow: hidden; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08); }
.node { fill: var(--edge-faded); }
.view { fill: var(--accent); fill-opacity: 0.15; stroke: var(--accent); stroke-width: 1; vector-effect: non-scaling-stroke; }
</style>
