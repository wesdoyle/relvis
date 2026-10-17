<script setup lang="ts">
import type { Relationship } from '@verdant/core/browser';
const props = defineProps<{ endpoints: [string, string]; paths: Relationship[][]; pi: number; audit: boolean; known: Set<string>; samePartition?: boolean; hidden?: Set<string>; picked?: [string, string] | null }>();
defineEmits<{ choose: [i: number]; show: []; clear: []; focus: [id: string]; enableAudit: [] }>();
interface Hop { from: string; to: string; fromColumns: string[]; toColumns: string[]; id: string }
/** Hops oriented along the walk from the first endpoint. */
function hops(p: Relationship[]): Hop[] {
  const out: Hop[] = []; let cur = props.endpoints[0];
  for (const r of p) {
    const fwd = r.from === cur;
    out.push({ id: r.id, from: cur, to: fwd ? r.to : r.from, fromColumns: fwd ? r.fromColumns : r.toColumns, toColumns: fwd ? r.toColumns : r.fromColumns });
    cur = fwd ? r.to : r.from;
  }
  return out;
}
const short = (id: string) => id.split('.').pop() ?? id;
/** A table name in a chain; hidden tables still count in paths and are marked. */
const label = (id: string) => `${short(id)}${props.hidden?.has(id) ? ' (hidden)' : ''}`;
const chain = (p: Relationship[]) => [props.endpoints[0], ...hops(p).map((h) => h.to)];
const cols = (t: string, cs: string[]) => `${short(t)}.${cs.length > 1 ? `(${cs.join(', ')})` : cs[0]}`;
// The ends as picked: two partitions of one table fold to the same root, so the folded endpoints would read "payment → payment".
const ends = computed(() => (props.samePartition && props.picked ? props.picked : props.endpoints));
const chosenIndex = computed(() => Math.min(props.pi, props.paths.length - 1));
const chosen = computed(() => props.paths[chosenIndex.value] ?? null);
const long = computed(() => !!chosen.value && chosen.value.length > 3);
</script>
<template>
  <section class="inspector path" aria-label="Path">
    <h3>Path</h3>
    <p class="ends mono"><span :title="ends[0]">{{ short(ends[0]) }}</span> → <span :title="ends[1]">{{ short(ends[1]) }}</span></p>
    <p v-if="samePartition" class="muted">Both tables are partitions of the same table.</p>
    <template v-else-if="!paths.length">
      <p class="muted">{{ audit ? 'No foreign-key path.' : 'No foreign-key path without audit edges. Turn audit edges on to include them.' }}</p>
      <div v-if="!audit" class="actions"><button type="button" @click="$emit('enableAudit')">Turn audit edges on</button></div>
    </template>
    <ol v-else class="routes">
      <li v-for="(p, i) in paths" :key="i" :class="{ active: i === chosenIndex }">
        <button type="button" class="route" :aria-pressed="i === chosenIndex" :aria-label="`Path ${i + 1}, ${p.length} ${p.length === 1 ? 'hop' : 'hops'}`" @click="$emit('choose', i)">
          <span class="mono chain">{{ chain(p).map(label).join(' → ') }}</span>
          <span class="muted hopcount">{{ p.length }} {{ p.length === 1 ? 'hop' : 'hops' }}</span>
        </button>
        <ul v-if="i === chosenIndex" class="hops">
          <li v-for="h in hops(p)" :key="h.id" class="mono">{{ cols(h.from, h.fromColumns) }} → {{ cols(h.to, h.toColumns) }}</li>
        </ul>
      </li>
    </ol>
    <template v-if="chosen && long">
      <p class="muted">This path has {{ chosen.length }} hops; the canvas shows the first 3. Step through the chain by focusing each table.</p>
      <p class="links"><template v-for="(t, i) in chain(chosen)" :key="i"><span v-if="i" class="muted"> → </span><TableLink :id="t" :known="known" @focus="$emit('focus', $event)">{{ label(t) }}</TableLink></template></p>
    </template>
    <div class="actions">
      <button v-if="paths.length" type="button" @click="$emit('show')">Show on canvas</button>
      <button type="button" @click="$emit('clear')">Clear path</button>
    </div>
  </section>
</template>
<style scoped>
.path { border-bottom: 1px solid var(--border); padding-bottom: 12px; }
.path h3 { margin-top: 8px; }
.ends { font-weight: 600; margin: 2px 0 6px; }
.routes { list-style: none; margin: 0; padding: 0; }
.route { all: unset; box-sizing: border-box; display: flex; justify-content: space-between; gap: 8px; width: 100%; padding: 4px 6px; border-radius: 6px; cursor: pointer; border: 1px solid transparent; }
.route:hover { border-color: var(--border); }
.route:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.active > .route { border-color: var(--accent); background: var(--accent-soft); }
.chain { overflow-wrap: anywhere; }
.hopcount { white-space: nowrap; font-size: 11px; }
.hops { margin: 2px 0 6px 12px; font-size: 11px; color: var(--text-muted); }
</style>
