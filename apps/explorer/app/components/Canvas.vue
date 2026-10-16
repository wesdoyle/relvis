<script setup lang="ts">
const root = ref<HTMLElement | null>(null);
const canvas = useCanvas(root);
const emit = defineEmits<{ backgroundClick: []; fitRequest: [] }>();
function up(e: PointerEvent) { if (canvas.onPointerUp(e)) emit('backgroundClick'); }
function dbl(e: MouseEvent) { if (!(e.target as Element).closest('[data-table],[data-cluster],[data-edge],[data-node]')) emit('fitRequest'); }
defineExpose({ size: canvas.size, fit: canvas.fit, centerOn: canvas.centerOn, visibleRect: canvas.visibleRect, zoomBy: canvas.zoomBy, transform: canvas.transform, isVisible: canvas.isVisible, lod: canvas.lod });
provide('canvas', canvas);
const g = computed(() => `translate(${canvas.transform.value.x} ${canvas.transform.value.y}) scale(${canvas.transform.value.k})`);
</script>
<template>
  <div ref="root" class="canvas" @wheel="canvas.onWheel" @pointerdown="canvas.onPointerDown" @pointermove="canvas.onPointerMove" @pointerup="up" @pointercancel="canvas.onPointerCancel" @lostpointercapture="canvas.onLostCapture" @dblclick="dbl">
    <svg class="canvas-svg" :width="canvas.size.value.w" :height="canvas.size.value.h" role="img" aria-label="Schema diagram">
      <g :transform="g" :data-lod="canvas.lod.value"><slot :lod="canvas.lod.value" :k="canvas.transform.value.k" :is-visible="canvas.isVisible" /></g>
    </svg>
  </div>
</template>
<style scoped>
.canvas { position: relative; width: 100%; height: 100%; overflow: hidden; touch-action: none; cursor: grab; background: var(--bg); }
.canvas:active { cursor: grabbing; } .canvas-svg { display: block; }
</style>
