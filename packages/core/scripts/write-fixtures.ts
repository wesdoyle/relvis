import { writeFileSync, readFileSync } from 'node:fs';
import { syntheticCatalog } from '../src/fixtures/synthetic.ts';
import { buildDocumentFromCatalog, extractDump } from '../src/index.ts';
const dir = new URL('../fixtures/', import.meta.url);
const write = (name: string, doc: unknown) => writeFileSync(new URL(name, dir), JSON.stringify(doc) + '\n');
write('synthetic-500.json', buildDocumentFromCatalog(syntheticCatalog({ tables: 500, schemas: 6, seed: 7 })));
write('tiny.json', buildDocumentFromCatalog(await extractDump(readFileSync(new URL('tiny-schema.sql', dir), 'utf8'), { databaseName: 'tiny' })));
write('pagila.json', buildDocumentFromCatalog(await extractDump(readFileSync(new URL('pagila-schema.sql', dir), 'utf8'), { databaseName: 'pagila' })));
console.log('fixtures written');
