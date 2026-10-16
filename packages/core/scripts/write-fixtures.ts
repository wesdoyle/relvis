import { writeFileSync, readFileSync } from 'node:fs';
import { syntheticCatalog } from '../src/fixtures/synthetic.ts';
import { buildDocumentFromCatalog, extractDump, syntheticStats } from '../src/index.ts';
const dir = new URL('../fixtures/', import.meta.url);
const write = (name: string, doc: unknown) => writeFileSync(new URL(name, dir), JSON.stringify(doc) + '\n');
const synthetic = syntheticCatalog({ tables: 500, schemas: 6, seed: 7 });
write('synthetic-500.json', buildDocumentFromCatalog(synthetic, {}, syntheticStats(synthetic, { seed: 7, collectedAt: '2026-10-16T00:00:00Z' })));
// extractDump stamps the current time; pin it so regenerating produces identical files (the fingerprint ignores it)
const dump = async (file: string, databaseName: string) => {
  const catalog = await extractDump(readFileSync(new URL(file, dir), 'utf8'), { databaseName });
  return { ...catalog, database: { ...catalog.database, extractedAt: '2026-10-16T00:00:00Z' } };
};
write('tiny.json', buildDocumentFromCatalog(await dump('tiny-schema.sql', 'tiny')));
const pagila = await dump('pagila-schema.sql', 'pagila');
// pagila's statistics come from a replica so the fixture also shows medium and low confidence findings
write('pagila.json', buildDocumentFromCatalog(pagila, {}, syntheticStats(pagila, { seed: 11, collectedAt: '2026-10-16T00:00:00Z', replica: true })));
console.log('fixtures written');
