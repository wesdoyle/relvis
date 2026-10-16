import { defineCommand } from 'citty';
import { coverageLine } from '@flowerd/core';
import { readDocument, guarded } from '../io.ts';

export default defineCommand({
  meta: { name: 'analyze', description: 'Print clusters, hubs, junctions and warnings for a schema document' },
  args: { schema: { type: 'string', required: true, description: 'Path to schema.json' } },
  run: guarded((args: { schema: string }) => {
    const doc = readDocument(args.schema);
    const { analysis: a, catalog: c } = doc;
    const lines: string[] = [];
    lines.push(`${c.database.name} (${c.database.source}) — ${c.tables.length} tables, ${a.relationships.length} relationships`);
    lines.push(`\nClusters (${a.clusters.length})`);
    for (const k of a.clusters) lines.push(`  ${k.id.padEnd(32)} ${String(k.tables.length).padStart(4)} tables  e.g. ${k.tables.slice(0, 3).map((t) => t.split('.')[1]).join(', ')}`);
    lines.push(`\nHubs (${a.hubs.length})`);
    for (const h of a.hubs) lines.push(`  ${h.table.padEnd(40)} ${h.inbound} inbound`);
    lines.push(`\nJunctions (${a.junctions.length})`);
    for (const j of a.junctions) lines.push(`  junction ${j.table}: ${j.left} <-> ${j.right}`);
    lines.push(`\nAudit relationships: ${a.relationships.filter((r) => r.audit).length}`);
    const cf = a.findings.filter((f) => f.category === 'cleanup');
    const n = (sev: string) => cf.filter((f) => f.severity === sev).length;
    lines.push(`\nCleanup findings: ${cf.length} (high ${n('high')}, medium ${n('medium')}, low ${n('low')})`);
    lines.push(`  ${coverageLine(doc)}`);
    lines.push(`\nWarnings (${c.extraction.warnings.length})`);
    for (const w of c.extraction.warnings) lines.push(`  [${w.code}] ${w.message}`);
    console.log(lines.join('\n'));
  }),
});
