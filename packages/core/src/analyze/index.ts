import type { Analysis, Catalog, SchemaDocument } from '../model/types.ts';
import { buildDocument } from '../model/build.ts';
import { deriveRelationships } from './relationships.ts';
import { findJunctions } from './junctions.ts';
import { findHubs } from './hubs.ts';
import { computeImportance } from './importance.ts';
import { findClusters, clusterEdges } from './clusters.ts';
import { partitionRoots } from '../model/partitions.ts';
import type { AnalyzeOptions } from './options.ts';

export function analyze(catalog: Catalog, options: AnalyzeOptions = {}): Analysis {
  const relationships = deriveRelationships(catalog, options);
  // partitions are folded into their parent for clustering, so they do not count towards the hub percentile
  const roots = partitionRoots(catalog);
  const tableIds = catalog.tables.map((t) => t.id).filter((id) => !roots.has(id));
  const hubs = findHubs(relationships, tableIds, options);
  const { clusters, tableCluster } = findClusters(catalog, relationships, hubs, options);
  return { relationships, junctions: findJunctions(catalog, relationships, options), hubs, clusters, clusterEdges: clusterEdges(relationships, tableCluster), importance: computeImportance(catalog, relationships), tableCluster, findings: [], cleanupScore: {} };
}

export function buildDocumentFromCatalog(catalog: Catalog, options: AnalyzeOptions = {}): SchemaDocument {
  return buildDocument(catalog, analyze(catalog, options));
}
