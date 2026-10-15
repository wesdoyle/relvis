import type { Analysis, Catalog, SchemaDocument } from '../model/types.ts';
import { buildDocument } from '../model/build.ts';
import { deriveRelationships } from './relationships.ts';
import { findJunctions } from './junctions.ts';
import { findHubs } from './hubs.ts';
import { computeImportance } from './importance.ts';
import { findClusters, clusterEdges } from './clusters.ts';
import type { AnalyzeOptions } from './options.ts';

export function analyze(catalog: Catalog, options: AnalyzeOptions = {}): Analysis {
  const relationships = deriveRelationships(catalog, options);
  const tableIds = catalog.tables.map((t) => t.id);
  const hubs = findHubs(relationships, tableIds, options);
  const { clusters, tableCluster } = findClusters(catalog, relationships, hubs, options);
  return { relationships, junctions: findJunctions(catalog, relationships, options), hubs, clusters, clusterEdges: clusterEdges(relationships, tableCluster), importance: computeImportance(catalog, relationships), tableCluster };
}

export function buildDocumentFromCatalog(catalog: Catalog, options: AnalyzeOptions = {}): SchemaDocument {
  return buildDocument(catalog, analyze(catalog, options));
}
