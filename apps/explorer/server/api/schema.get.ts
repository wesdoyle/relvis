import { buildDocumentFromCatalog, extractLive } from '@flowerd/core';
import { getCachedDocument } from '../utils/schemaCache';
import { connectionFromConfig, describeLiveFailure } from '../utils/liveConnection';

// Notices (for example an unverified TLS certificate) are logged once, not on every cache refresh.
const noticed = new Set<string>();
const onNotice = (m: string) => { if (!noticed.has(m)) { noticed.add(m); console.warn(`[flowerd] notice: ${m}`); } };

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event);
  let conn;
  try { conn = connectionFromConfig(config, process.env); }
  catch (e) { const f = describeLiveFailure(e, {}); throw createError({ statusCode: 500, message: f.message, data: { hint: f.hint, host: f.host, database: f.database } }); }
  if (!conn) throw createError({ statusCode: 500, message: 'No database connection is configured', data: { hint: 'Start with `flowerd serve --url …` (or DATABASE_URL / PG* variables), or use static mode.' } });
  const ttl = Number(config.cacheTtlSeconds);
  const ttlSeconds = Number.isFinite(ttl) && ttl >= 0 ? ttl : 300;
  try {
    return await getCachedDocument(async () => buildDocumentFromCatalog(await extractLive(conn, { onNotice })), ttlSeconds * 1000);
  } catch (e) {
    const f = describeLiveFailure(e, conn);
    throw createError({ statusCode: 500, message: f.message, data: { hint: f.hint, host: f.host, database: f.database } });
  }
});
