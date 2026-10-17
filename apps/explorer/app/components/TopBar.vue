<script setup lang="ts">
import type { SchemaDocument } from '@verdant/core/browser';
const props = withDefaults(defineProps<{ doc: SchemaDocument; mode: 'static' | 'live'; theme?: 'system' | 'light' | 'dark'; lens: 'structure' | 'cleanup'; hasFindings: boolean }>(), { theme: 'system' });
const next = computed(() => (props.theme === 'system' ? 'dark' : props.theme === 'dark' ? 'light' : 'system'));
defineEmits<{ openPalette: []; toggleTheme: []; openReport: []; refresh: []; lens: [lens: 'structure' | 'cleanup'] }>();
const extracted = computed(() => {
  const at = Date.parse(props.doc.catalog.database.extractedAt);
  if (Number.isNaN(at)) return 'extraction time unknown';
  const ms = Date.now() - at;
  if (ms < 0) return `extracted ${new Date(at).toLocaleDateString()}`;
  const h = Math.round(ms / 3.6e6);
  return `extracted ${h < 1 ? 'just now' : h < 48 ? `${h} h ago` : `${Math.round(h / 24)} d ago`}`;
});
const shortcut = ref('Ctrl K');
onMounted(() => { if (/Mac|iPhone|iPad/.test(navigator.platform)) shortcut.value = '⌘K'; });
const warnings = computed(() => props.doc.catalog.extraction.warnings.length);
</script>
<template>
  <header class="topbar">
    <span class="brand">verdant</span>
    <span class="db">{{ doc.catalog.database.name }}</span>
    <span class="badge" :class="mode">{{ mode }}</span>
    <span class="muted">{{ extracted }}</span>
    <LensSwitcher class="lens-switch" :lens="lens" :has-findings="hasFindings" @change="(l) => $emit('lens', l)" />
    <button class="search" @click="$emit('openPalette')"><span>Search tables, columns, comments…</span><kbd>{{ shortcut }}</kbd></button>
    <button v-if="warnings" class="icon warn" :title="`${warnings} extraction warnings`" @click="$emit('openReport')">⚠ {{ warnings }}</button>
    <button v-if="mode === 'live'" class="icon" title="Re-read the database" aria-label="Refresh" @click="$emit('refresh')">↻</button>
    <button class="icon" :title="`Theme: ${theme}. Click for ${next}.`" :aria-label="`Theme: ${theme}. Switch to ${next}`" @click="$emit('toggleTheme')">◐</button>
  </header>
</template>
<style scoped>
.topbar { grid-column: 1 / -1; display: flex; align-items: center; gap: 12px; padding: 6px 12px; border-bottom: 1px solid var(--border); background: var(--surface); min-width: 0; }
/* The grid columns are as wide as both panels, which can exceed a narrow viewport; the bar keeps to the viewport instead. */
.topbar { box-sizing: border-box; width: 100vw; max-width: 100vw; position: sticky; left: 0; }
.brand { font-weight: 700; letter-spacing: 0.02em; }
.db { font-family: var(--font-mono); font-size: 13px; }
.muted { color: var(--text-muted); font-size: 12px; white-space: nowrap; }
.badge { font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; padding: 1px 6px; border-radius: 4px; background: var(--accent-soft); }
.lens-switch { margin-left: auto; }
.search { display: flex; justify-content: space-between; align-items: center; gap: 12px; width: min(24rem, 40vw); text-align: left; padding: 5px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--text-muted); cursor: pointer; font: inherit; }
.search span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
kbd { font: 11px var(--font-ui); flex: none; border: 1px solid var(--border); border-radius: 4px; padding: 0 4px; }
.icon { font: inherit; color: inherit; background: none; border: 0; cursor: pointer; padding: 2px 6px; border-radius: 6px; }
.icon:hover { background: var(--accent-soft); }
.warn { color: var(--warn); }
@media (max-width: 640px) {
  .topbar { gap: 8px; }
  .db { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .topbar .badge, .topbar .muted, .search kbd { display: none; }
  .lens-switch { margin-left: 0; flex: none; }
  .search { flex: 1 1 0; width: auto; min-width: 0; }
}
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
</style>
