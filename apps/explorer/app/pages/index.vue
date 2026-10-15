<script setup lang="ts">
const { doc, error, loading, reload } = useSchemaDocument();
</script>
<template>
  <main class="app">
    <ErrorPanel v-if="error" :error="error" @retry="reload" />
    <p v-else-if="loading || !doc" class="loading">Loading schema…</p>
    <div v-else class="loaded">{{ doc.catalog.database.name }}: {{ doc.catalog.tables.length }} tables</div>
  </main>
</template>
