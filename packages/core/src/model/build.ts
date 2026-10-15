import { fingerprint } from './fingerprint.ts';
import type { Analysis, Catalog, SchemaDocument } from './types.ts';

/** Assembles a document and stamps the catalog fingerprint (Node only: fingerprint uses node:crypto). */
export function buildDocument(catalog: Catalog, analysis: Analysis): SchemaDocument {
  return { version: 1, catalog: { ...catalog, database: { ...catalog.database, fingerprint: fingerprint(catalog) } }, analysis };
}
