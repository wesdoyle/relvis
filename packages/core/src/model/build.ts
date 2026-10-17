import { fingerprint } from './fingerprint.ts';
import type { Analysis, Catalog, SchemaDocument, Stats } from './types.ts';

/** Assembles a document and stamps the catalog fingerprint (Node only: fingerprint uses node:crypto). */
export function buildDocument(catalog: Catalog, analysis: Analysis, stats?: Stats | null): SchemaDocument {
  const doc: SchemaDocument = { version: 1, catalog: { ...catalog, database: { ...catalog.database, fingerprint: fingerprint(catalog) } }, analysis };
  if (stats) doc.stats = stats;
  return doc;
}
