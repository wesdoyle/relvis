<script setup lang="ts">
import type { LoadError } from '~/composables/useSchemaDocument';
const props = defineProps<{ error: LoadError }>();
const target = computed(() => [props.error.host && `Host: ${props.error.host}`, props.error.database && `Database: ${props.error.database}`].filter(Boolean).join(' · '));
defineEmits<{ retry: [] }>();
const hints: Record<LoadError['kind'], string> = {
  network: 'In static mode, schema.json must sit next to index.html. In live mode, the server must be running.',
  invalid: 'Regenerate the file with `flowerd extract`.',
  server: 'Check DATABASE_URL, network access to the database, and that the user can read pg_catalog.',
};
</script>
<template>
  <section class="error-panel" role="alert">
    <h1>flowerd could not load the schema</h1>
    <p class="message">{{ error.message }}</p>
    <p v-if="target" class="target" data-target>{{ target }}</p>
    <p class="hint">{{ error.hint ?? hints[error.kind] }}</p>
    <ul v-if="error.details?.length"><li v-for="d in error.details" :key="d"><code>{{ d }}</code></li></ul>
    <button type="button" @click="$emit('retry')">Try again</button>
  </section>
</template>
<style scoped>
.error-panel { max-width: 40rem; margin: 10vh auto; padding: 1.5rem; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); }
.message { font-weight: 600; } .target { font-family: var(--font-mono); font-size: 13px; } .hint { color: var(--text-muted); }
</style>
