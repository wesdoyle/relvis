import { SchemaDocumentSchema } from './schema.ts';
import { fingerprint } from './fingerprint.ts';
import type { Analysis, Catalog, SchemaDocument } from './types.ts';

export function emptyAnalysis(): Analysis {
  return { relationships: [], junctions: [], hubs: [], clusters: [], clusterEdges: [], importance: {}, tableCluster: {} };
}

export function buildDocument(catalog: Catalog, analysis: Analysis): SchemaDocument {
  return { version: 1, catalog: { ...catalog, database: { ...catalog.database, fingerprint: fingerprint(catalog) } }, analysis };
}

export function parseDocument(json: unknown): SchemaDocument {
  return SchemaDocumentSchema.parse(json);
}
