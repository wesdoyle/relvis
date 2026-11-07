// Where the context command's document comes from. For now that is always a file on disk; the live read that
// extracts first and writes to defaultDocumentPath() replaces loadContextDocument alone.
import { connectionArgs, hasConnectionFlags } from './connection.ts';
import { discoverDocument } from './discover.ts';
import { CliError } from './io.ts';

/** citty definitions of the flags that choose the document; the context command and the MCP server both take them. */
export const documentArgs = {
  schema: { type: 'string', description: 'Path to schema.json (default: $VERDANT_SCHEMA, ./verdant/schema.json, ./schema.json)' },
  'stale-days': { type: 'string', description: 'Age in days after which the answer warns that the document is stale (default 7)' },
  live: { type: 'boolean', description: 'Extract from the database first (DATABASE_URL or PG* variables; connection flags imply this)' },
  ...connectionArgs('port'),
} as const;

/** The absolute path of the document to answer from. */
export async function loadContextDocument(args: Record<string, unknown>, env: NodeJS.ProcessEnv, cwd: string): Promise<string> {
  if (args['live'] || hasConnectionFlags(args)) throw new CliError('--live and connection flags are not supported yet');
  // A repeated flag arrives as an array; the last one wins, as in most CLIs.
  const schema = Array.isArray(args['schema']) ? (args['schema'] as unknown[]).at(-1) : args['schema'];
  return discoverDocument(schema === undefined ? undefined : String(schema), env, cwd);
}
