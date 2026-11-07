// Where the context command finds its schema document. The two surfaces that answer agent queries (this CLI and the
// MCP server) look in the same places in the same order so that an agent configured for one works with the other.
import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CliError } from './io.ts';
import { MARKER } from './staticSite.ts';

export const DISCOVERY_PATHS = ['verdant/schema.json', 'schema.json'] as const;

const EXTRACT_HINT = `  create one with: verdant extract --host <host> --dbname <db> --user <user> -o ${DISCOVERY_PATHS[0]}`;

const isFile = (p: string): boolean => {
  try { return statSync(p).isFile(); } catch { return false; }
};

/**
 * --schema, then VERDANT_SCHEMA, then ./verdant/schema.json, then ./schema.json. An explicit flag or variable naming
 * a missing file is an error naming it; nothing found lists what was tried and the command that would create one.
 * Exit code 1: a missing document is not a usage error. An empty --schema is a path that cannot be read; an empty
 * VERDANT_SCHEMA is the same as an unset one, the usual meaning of an empty variable.
 */
export function discoverDocument(explicit: string | undefined, env: NodeJS.ProcessEnv, cwd: string): string {
  const named: [string | undefined, string][] = [[explicit, '--schema'], [env['VERDANT_SCHEMA'] || undefined, 'VERDANT_SCHEMA']];
  for (const [value, origin] of named) {
    if (value === undefined) continue;
    const path = resolve(cwd, value);
    if (!isFile(path)) throw new CliError(`cannot read ${path} (${origin})`, 1);
    return path;
  }
  for (const rel of DISCOVERY_PATHS) {
    const path = resolve(cwd, rel);
    if (isFile(path)) return path;
  }
  const tried = DISCOVERY_PATHS.map((p) => `./${p}`).join(', ');
  throw new CliError(`no schema document found: pass --schema, set VERDANT_SCHEMA, or create one of ${tried}\n${EXTRACT_HINT}`, 1);
}

/** Where a live first read would write: the discovered path, else ./verdant/schema.json. */
export function defaultDocumentPath(cwd: string): string {
  for (const rel of DISCOVERY_PATHS) {
    const path = resolve(cwd, rel);
    if (isFile(path)) return path;
  }
  return resolve(cwd, DISCOVERY_PATHS[0]);
}

/** The static site the document belongs to when it sits next to a .verdant-build marker, as a file:// URL ending in /; else null. */
export function siteUrlFor(documentPath: string): string | null {
  const dir = dirname(resolve(documentPath));
  if (!existsSync(join(dir, MARKER))) return null;
  // The trailing separator makes the URL name the directory, so index.html can be appended without a second slash.
  return pathToFileURL(dir + sep).href;
}
