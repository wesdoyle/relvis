import { readFileSync, writeFileSync } from 'node:fs';
import { parseDocument, type SchemaDocument } from '@flowerd/core';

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

export function writeDocument(path: string, doc: SchemaDocument): void {
  writeFileSync(path, JSON.stringify(doc) + '\n');
}

/** Masks userinfo in connection strings, up to the last @ before the first /. */
export function maskCredentials(message: string): string {
  return message.replace(/:\/\/[^/]*@/g, '://***@');
}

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
