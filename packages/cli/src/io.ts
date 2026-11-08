import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { parseDocument, type SchemaDocument } from '@verdant/core';

export class CliError extends Error {
  constructor(message: string, public exitCode = 2) { super(message); }
}

export function readDocument(path: string): SchemaDocument {
  let json: unknown;
  try { json = JSON.parse(readFileSync(path, 'utf8')); }
  catch (e) { throw new CliError(`cannot read ${path}: ${(e as Error).message}`); }
  try { return parseDocument(json); }
  catch (e) {
    const zod = e as { name?: string; issues?: { path: PropertyKey[]; message: string }[] };
    if (zod.name === 'ZodError' && Array.isArray(zod.issues)) {
      const issues = zod.issues.slice(0, 5).map((i) => `  ${i.path.map(String).join('.') || '(root)'}: ${i.message}`);
      throw new CliError(`${path} is not a valid schema document\n${issues.join('\n')}`);
    }
    throw e;
  }
}

/**
 * Writes the document through a temporary file in the same directory and renames it over the target, so a reader
 * (an explorer site, the MCP server's file watcher) never sees a half-written document. The temporary file is
 * removed when the write fails.
 */
export function writeDocument(path: string, doc: SchemaDocument): void {
  const tmp = `${path}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, JSON.stringify(doc) + '\n');
    renameSync(tmp, path);
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* nothing was written */ }
    throw e;
  }
}

export { maskCredentials } from '@verdant/core';

export function fail(e: unknown): never {
  const err = e as Error;
  console.error(`error: ${err.message}`);
  process.exit(err instanceof CliError ? err.exitCode : 1);
}

/** Wraps a command body so every error goes through fail() regardless of citty's handling. */
export function guarded<A>(fn: (args: A) => void | Promise<void>): (ctx: { args: A }) => Promise<void> {
  return async ({ args }) => {
    try { await fn(args); } catch (e) { fail(e); }
  };
}
