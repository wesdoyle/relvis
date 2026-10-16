<script setup lang="ts">
import type { Cluster, SchemaDocument } from '@flowerd/core/browser';
import { clusterLabel } from '~/utils/clusterName';
const props = defineProps<{ doc: SchemaDocument; cluster: Cluster; clusterNames?: Record<string, string> }>();
defineEmits<{ focus: [id: string]; select: [id: string] }>();
const rows = computed(() => [...props.cluster.tables].sort((a, b) => (props.doc.analysis.importance[b] ?? 0) - (props.doc.analysis.importance[a] ?? 0)));
const edges = computed(() => props.doc.analysis.clusterEdges.filter((e) => e.from === props.cluster.id || e.to === props.cluster.id));
const other = (e: { from: string; to: string }) => (e.from === props.cluster.id ? e.to : e.from);
const otherLabel = (e: { from: string; to: string }) => { const id = other(e); const c = props.doc.analysis.clusters.find((x) => x.id === id); return c ? clusterLabel(c, props.clusterNames) : id; };
</script>
<template>
  <section>
    <h2 tabindex="-1">{{ clusterLabel(cluster, clusterNames) }} <span class="badge">{{ cluster.schema }}</span></h2>
    <p class="muted">{{ cluster.tables.length }} tables · {{ edges.reduce((n, e) => n + e.count, 0) }} relationships to other clusters</p>
    <h3>Tables</h3>
    <ul><li v-for="t in rows" :key="t"><button type="button" class="link rowlink mono" @click="$emit('focus', t)">{{ t }}</button></li></ul>
    <h3>Connected clusters</h3>
    <ul><li v-for="e in edges" :key="e.from + e.to"><button type="button" class="link rowlink" @click="$emit('select', other(e))">{{ otherLabel(e) }} · {{ e.count }}</button></li></ul>
  </section>
</template>
