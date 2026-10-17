import { buildDocumentFromCatalog, extractLiveWithStats, type ConnectionOptions, type SchemaDocument } from '@flowerd/core';

/**
 * Extracts the live database with usage statistics, as `flowerd extract` does by default, and analyses it with the
 * default cleanup thresholds. A stats query the role may not run leaves that part empty and records a warning;
 * it does not fail the request.
 */
export async function loadLiveDocument(conn: string | ConnectionOptions, onNotice: (message: string) => void): Promise<SchemaDocument> {
  const { catalog, stats } = await extractLiveWithStats(conn, { stats: true, onNotice });
  return buildDocumentFromCatalog(catalog, {}, stats);
}
