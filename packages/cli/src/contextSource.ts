// Where the context command's document comes from. For now that is always a file on disk; the live read that
// extracts first and writes to defaultDocumentPath() replaces this one function.
import { hasConnectionFlags } from './connection.ts';
import { discoverDocument } from './discover.ts';
import { CliError } from './io.ts';

/** The absolute path of the document to answer from. */
export async function loadContextDocument(args: Record<string, unknown>, env: NodeJS.ProcessEnv, cwd: string): Promise<string> {
  if (args['live'] || hasConnectionFlags(args)) throw new CliError('--live and connection flags are not supported yet');
  const explicit = args['schema'] === undefined ? undefined : String(args['schema']);
  return discoverDocument(explicit, env, cwd);
}
