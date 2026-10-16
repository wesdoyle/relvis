<script setup lang="ts">
import { useId } from 'vue';
const contentId = useId();
defineProps<{ side: 'left' | 'right'; open: boolean; title: string }>();
defineEmits<{ 'update:open': [v: boolean] }>();
// Arrow keys in a panel belong to its controls (lists, text, the rail); they must not also move the canvas selection.
function keepArrows(e: KeyboardEvent) { if (e.key.startsWith('Arrow')) e.stopPropagation(); }
</script>
<template>
  <aside class="panel" :class="[side, { open }]" :aria-label="title" @keydown="keepArrows">
    <button class="toggle" :aria-label="`Toggle ${title}`" :aria-expanded="open" :aria-controls="open ? contentId : undefined" @click="$emit('update:open', !open)">{{ open ? (side === 'left' ? '‹' : '›') : (side === 'left' ? '›' : '‹') }}</button>
    <div v-if="open" :id="contentId" class="content"><h2>{{ title }}</h2><slot /></div>
  </aside>
</template>
<style scoped>
.panel { position: relative; background: var(--surface); width: 16px; min-height: 0; transition: width 150ms; }
.panel.open { width: 280px; } .panel.right.open { width: 360px; }
/* The colour is part of the shorthand: `border-right: 1px solid` alone resets it to currentColor (the text colour). */
.panel.left { border-right: 1px solid var(--border); } .panel.right { border-left: 1px solid var(--border); }
.toggle { position: absolute; top: 8px; z-index: 2; width: 16px; height: 24px; border: 0; background: var(--border); color: var(--text-muted); cursor: pointer; padding: 0; line-height: 1; }
.left .toggle { right: -1px; } .right .toggle { left: -1px; }
.content { height: 100%; display: flex; flex-direction: column; overflow: hidden; }
h2 { margin: 0; padding: 10px 24px 6px 12px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-muted); font-weight: 600; }
.right h2 { padding: 10px 12px 6px 24px; }
:slotted(*) { flex: 1; min-height: 0; overflow: auto; }
.toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
</style>
