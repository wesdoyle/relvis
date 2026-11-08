// Where the context command's document comes from: a file found by discovery, or a fresh extraction from a live
// database written to that same place. The CLI and the MCP server both load through here, so an agent configured for
// one gets the same document from the other.
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DEFAULT_STALE_DAYS, buildDocumentFromCatalog, extractLiveWithStats, type Stats } from '@verdant/core';
import { connectionArgs, connectionFailure, connectionFromArgs, connectionRequested, hasConnectionFlags, printNotice } from './connection.ts';
import { defaultDocumentPath, discoverDocument } from './discover.ts';
import { CliError, writeDocument } from './io.ts';

/** citty definitions of the flags that choose the document; the context command and the MCP server both take them. */
export const documentArgs = {
  schema: { type: 'string', description: 'Path to schema.json (default: $VERDANT_SCHEMA, ./verdant/schema.json, ./schema.json); with a live read, where it is written' },
  'stale-days': { type: 'string', description: `Age in days after which the answer warns that the document is stale (default ${DEFAULT_STALE_DAYS})` },
  live: { type: 'boolean', description: 'Extract from the database first and write the document (DATABASE_URL or PG* variables; connection flags imply this)' },
  ...connectionArgs('port'),
} as const;

/** The --schema value as a path, or undefined. A repeated flag arrives as an array; the last one wins, as in most CLIs. */
function schemaFlag(args: Record<string, unknown>): string | undefined {
  const v = Array.isArray(args['schema']) ? (args['schema'] as unknown[]).at(-1) : args['schema'];
  return v === undefined ? undefined : String(v);
}

/**
 * The absolute path of the document to answer from. With connection flags or --live, the database is extracted first
 * (with usage statistics) and the document written where discovery would find it: --schema, else VERDANT_SCHEMA,
 * else the discovered file or ./verdant/schema.json. Later queries then answer from that file without connecting.
 * Credentials follow the rules of `extract`: no --password flag, masked errors, only the database name in the document.
 */
export async function loadContextDocument(args: Record<string, unknown>, env: NodeJS.ProcessEnv, cwd: string): Promise<string> {
  const schema = schemaFlag(args);
  if (!args['live'] && !hasConnectionFlags(args)) return discoverDocument(schema, env, cwd);
  // The target and the connection are validated (and any password read) before anything connects.
  if (schema === '') throw new CliError('--schema must name a file');
  // An empty VERDANT_SCHEMA is the same as an unset one, as in discovery.
  const named = schema ?? (env['VERDANT_SCHEMA'] || undefined);
  const target = named === undefined ? defaultDocumentPath(cwd) : resolve(cwd, named);
  if (!connectionRequested(args, env)) throw new CliError('provide --url (or DATABASE_URL), connection flags such as --host (or PG* variables)');
  const conn = await connectionFromArgs(args, env, 'port');
  let catalog; let stats: Stats | null;
  try { ({ catalog, stats } = await extractLiveWithStats(conn, { stats: true, onNotice: printNotice })); }
  catch (e) { throw connectionFailure(e); }
  const doc = buildDocumentFromCatalog(catalog, {}, stats);
  mkdirSync(dirname(target), { recursive: true });
  writeDocument(target, doc);
  console.error(`wrote ${target}: ${doc.catalog.tables.length} tables, ${doc.analysis.findings.length} findings`);
  return target;
}
