<script setup lang="ts">
// Pointer-only: edges are not focusable. Keyboard readers get the same details in the inspector by selecting the
// relationship (from a table's inbound and outbound lists).
defineProps<{ title: string; lines: string[]; x: number; y: number }>();
</script>
<template>
  <div class="edge-tip" role="tooltip" data-edge-tooltip :style="{ left: `${x}px`, top: `${y}px` }">
    <div class="title mono">{{ title }}</div>
    <div v-for="(l, i) in lines" :key="i" class="line" :class="{ mono: l.includes('→') }">{{ l }}</div>
  </div>
</template>
<style scoped>
.edge-tip { position: absolute; z-index: 4; pointer-events: none; max-width: 340px; padding: 6px 9px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); color: var(--text); font-size: 12px; line-height: 1.45; box-shadow: 0 4px 14px rgb(0 0 0 / 0.12); }
.title { font-weight: 600; margin-bottom: 2px; overflow-wrap: anywhere; }
.line { color: var(--text-muted); overflow-wrap: anywhere; }
.line.mono { color: var(--text); font-size: 11.5px; }
</style>
