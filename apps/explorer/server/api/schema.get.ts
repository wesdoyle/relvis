import { buildDocumentFromCatalog, extractLive } from '@flowerd/core';
import { getCachedDocument, sanitizeDbError } from '../utils/schemaCache';

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event);
  const url = config.databaseUrl || process.env['DATABASE_URL'];
  if (!url) throw createError({ statusCode: 500, message: 'DATABASE_URL is not set', data: { hint: 'Start with DATABASE_URL=postgres://... or use static mode.' } });
  try {
    return await getCachedDocument(async () => buildDocumentFromCatalog(await extractLive(url)), Number(config.cacheTtlSeconds) * 1000);
  } catch (e) {
    throw createError({ statusCode: 500, message: sanitizeDbError(e), data: { hint: 'Check the connection string, network access, and that the role can read pg_catalog.' } });
  }
});
