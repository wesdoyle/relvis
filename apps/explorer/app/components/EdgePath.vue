<script setup lang="ts">
import type { FocusScene } from '~/utils/focusLayout';
import { endMarks, edgeD, markPath, segmentDir, MARK_ROTATION } from '~/utils/notation';
import type { Lod } from '~/utils/viewport';
const props = defineProps<{ edge: FocusScene['edges'][number]; lod: Lod; highlighted: boolean; dimmed: boolean; selected?: boolean }>();
defineEmits<{ hover: [id: string | null]; select: [id: string] }>();
const pts = computed(() => props.edge.points);
const d = computed(() => edgeD(pts.value));
const marks = computed(() => endMarks(props.edge.meta));
// For junction edges the ELK source is meta.from, so end labels swap; harmless because both ends are crow's feet.
// ELK edge runs referenced(to) → referencing(from); points[0] touches `to`, last point touches `from`.
const toEnd = computed(() => { const p = pts.value; const a = p[1] ?? p[0]!; return { x: p[0]!.x, y: p[0]!.y, dir: segmentDir(a, p[0]!) }; });
const fromEnd = computed(() => { const p = pts.value; const n = p.length; const a = p[n - 2] ?? p[n - 1]!; return { x: p[n - 1]!.x, y: p[n - 1]!.y, dir: segmentDir(a, p[n - 1]!) }; });
const dashed = computed(() => props.edge.meta.kind === 'view');
const audit = computed(() => props.edge.meta.rel?.audit ?? false);
</script>
<template>
  <g class="edge" :class="{ highlighted, dimmed, dashed, audit, selected, [edge.meta.kind]: true }" :data-edge="edge.id"
     @pointerenter="$emit('hover', edge.id)" @pointerleave="$emit('hover', null)" @click.stop="$emit('select', edge.id)">
    <path class="hit" :d="d" />
    <path class="line" :d="d" />
    <template v-if="lod === 'full'">
      <path class="mark" :d="markPath(marks.atTo, toEnd.dir)" :transform="`translate(${toEnd.x} ${toEnd.y}) rotate(${MARK_ROTATION[toEnd.dir]})`" />
      <path class="mark" :d="markPath(marks.atFrom, fromEnd.dir)" :transform="`translate(${fromEnd.x} ${fromEnd.y}) rotate(${MARK_ROTATION[fromEnd.dir]})`" />
    </template>
  </g>
</template>
<style scoped>
.edge .hit { fill: none; stroke: transparent; stroke-width: 12; pointer-events: stroke; }
.edge .line { fill: none; stroke: var(--edge); stroke-width: 1.4; vector-effect: non-scaling-stroke; }
.edge .mark { fill: var(--bg); stroke: var(--edge); stroke-width: 1.4; vector-effect: non-scaling-stroke; }
.edge.dashed .line { stroke-dasharray: 5 4; }
.edge.view .line { stroke: var(--text-muted); }
.edge.audit .line, .edge.audit .mark { stroke: var(--text-muted); opacity: 0.7; }
.edge.highlighted .line, .edge.highlighted .mark { stroke: var(--accent); stroke-width: 2.2; opacity: 1; }
.edge.dimmed .line, .edge.dimmed .mark { stroke: var(--edge-faded); }
.edge.selected .line, .edge.selected .mark { stroke: var(--accent); stroke-width: 2.4; opacity: 1; }
</style>
