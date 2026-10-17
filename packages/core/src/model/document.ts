import { SchemaDocumentSchema } from './schema.ts';
import type { Analysis, SchemaDocument } from './types.ts';

// Node-free: this module is part of the @verdant/core/browser entry. buildDocument lives in build.ts.

export function emptyAnalysis(): Analysis {
  return { relationships: [], junctions: [], hubs: [], clusters: [], clusterEdges: [], importance: {}, tableCluster: {}, findings: [], cleanupScore: {} };
}

export function parseDocument(json: unknown): SchemaDocument {
  return SchemaDocumentSchema.parse(json);
}
