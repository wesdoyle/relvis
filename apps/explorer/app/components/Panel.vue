<script setup lang="ts">
import { ref, useId, watch } from 'vue';
export interface PanelTab { id: string; label: string; count?: number }
const contentId = useId();
const tabsId = useId();
const props = defineProps<{ side: 'left' | 'right'; open: boolean; title: string; tabs?: PanelTab[]; activeTab?: string }>();
const emit = defineEmits<{ 'update:open': [v: boolean]; 'update:activeTab': [id: string] }>();
// Arrow keys in a panel belong to its controls (lists, text, the rail); they must not also move the canvas selection.
function keepArrows(e: KeyboardEvent) { if (e.key.startsWith('Arrow')) e.stopPropagation(); }
const tabId = (id: string) => `${tabsId}-tab-${id}`;
const tabEls = ref<HTMLButtonElement[]>([]);
// Set by an arrow key so focus follows the tab once the parent has switched to it (a click already has focus there).
let focusOnSwitch = false;
function onTabKey(e: KeyboardEvent, i: number) {
  const tabs = props.tabs ?? [];
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
  e.preventDefault();
  const j = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
  const next = tabs[j]; if (!next) return;
  focusOnSwitch = true;
  emit('update:activeTab', next.id);
}
watch(() => props.activeTab, (id) => {
  if (!focusOnSwitch) return;
  focusOnSwitch = false;
  tabEls.value.find((el) => el.dataset.tab === id)?.focus();
}, { flush: 'post' });
</script>
<template>
  <aside class="panel" :class="[side, { open }]" :aria-label="title" @keydown="keepArrows">
    <button class="toggle" :aria-label="`Toggle ${title}`" :aria-expanded="open" :aria-controls="open ? contentId : undefined" @click="$emit('update:open', !open)">{{ open ? (side === 'left' ? '‹' : '›') : (side === 'left' ? '›' : '‹') }}</button>
    <div v-if="open" :id="contentId" class="content">
      <template v-if="tabs?.length">
        <div class="tabs" role="tablist" :aria-label="title">
          <button v-for="(t, i) in tabs" :id="tabId(t.id)" ref="tabEls" :key="t.id" type="button" role="tab" class="tab" :data-tab="t.id"
                  :aria-selected="t.id === activeTab" :aria-controls="t.id === activeTab ? `${tabsId}-panel` : undefined" :tabindex="t.id === activeTab ? 0 : -1"
                  @click="$emit('update:activeTab', t.id)" @keydown="onTabKey($event, i)">
            {{ t.label }}<span v-if="t.count !== undefined" class="count" data-count>{{ t.count }}</span>
          </button>
        </div>
        <div :id="`${tabsId}-panel`" class="tabpanel" role="tabpanel" :aria-labelledby="activeTab ? tabId(activeTab) : undefined"><slot /></div>
      </template>
      <template v-else><h2>{{ title }}</h2><slot /></template>
    </div>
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
.tabs { display: flex; gap: 2px; padding: 6px 12px 0 24px; border-bottom: 1px solid var(--border); flex: none; }
.left .tabs { padding: 6px 24px 0 12px; }
.tab { font: inherit; font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; font-weight: 600; color: var(--text-muted); background: none; border: 0; border-bottom: 2px solid transparent; padding: 4px 8px 5px; margin-bottom: -1px; cursor: pointer; }
.tab[aria-selected='true'] { color: var(--text); border-bottom-color: var(--accent); }
.tab:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: 4px; }
.count { display: inline-block; margin-left: 5px; min-width: 16px; padding: 0 4px; border-radius: 8px; background: var(--accent-soft); color: var(--text); font-size: 10px; line-height: 15px; letter-spacing: 0; text-align: center; }
.tabpanel { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
.toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
</style>
