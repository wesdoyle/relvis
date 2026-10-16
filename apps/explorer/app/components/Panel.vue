<script setup lang="ts">
defineProps<{ side: 'left' | 'right'; open: boolean; title: string }>();
defineEmits<{ 'update:open': [v: boolean] }>();
</script>
<template>
  <aside class="panel" :class="[side, { open }]" :aria-label="title">
    <button class="toggle" :aria-label="open ? `Collapse ${title}` : `Expand ${title}`" @click="$emit('update:open', !open)">{{ open ? (side === 'left' ? '‹' : '›') : (side === 'left' ? '›' : '‹') }}</button>
    <div v-if="open" class="content"><h2>{{ title }}</h2><slot /></div>
  </aside>
</template>
<style scoped>
.panel { position: relative; background: var(--surface); border-color: var(--border); width: 16px; min-height: 0; transition: width 150ms; }
.panel.open { width: 280px; } .panel.right.open { width: 360px; }
.panel.left { border-right: 1px solid; } .panel.right { border-left: 1px solid; }
.toggle { position: absolute; top: 8px; z-index: 2; width: 16px; height: 24px; border: 0; background: var(--border); color: var(--text-muted); cursor: pointer; padding: 0; line-height: 1; }
.left .toggle { right: -1px; } .right .toggle { left: -1px; }
.content { height: 100%; display: flex; flex-direction: column; overflow: hidden; }
h2 { margin: 0; padding: 10px 24px 6px 12px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--text-muted); font-weight: 600; }
.right h2 { padding: 10px 12px 6px 24px; }
.content > :not(h2) { flex: 1; min-height: 0; overflow: auto; }
</style>
