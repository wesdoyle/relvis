import { parse } from 'libpg-query';
import { stripPsql } from './strip.ts';
import { newWalker, walkStatement, finish } from './walk.ts';
import type { ExtractOptions } from '../options.ts';
import type { Catalog } from '../../model/types.ts';

export class DumpParseError extends Error {
  constructor(message: string, public line: number, public statement: string) { super(message); this.name = 'DumpParseError'; }
}

function lineOf(text: string, offset: number): number { return text.slice(0, offset).split('\n').length; }

/** Statement text without the whitespace and `--` comment lines pg_dump puts before it. */
function stripLeadingComments(text: string): string {
  let s = text;
  for (let prev = ''; prev !== s;) { prev = s; s = s.replace(/^\s+/, '').replace(/^--[^\n]*(\n|$)/, ''); }
  return s.trim();
}

export async function extractDump(sql: string, options: ExtractOptions & { databaseName?: string } = {}): Promise<Catalog> {
  const clean = stripPsql(sql);
  let result: { stmts: Array<{ stmt: Record<string, unknown>; stmt_location?: number; stmt_len?: number }> };
  try {
    result = (await parse(clean)) as never;
  } catch (e) {
    const err = e as { message?: string; sqlDetails?: { cursorPosition?: number } };
    const pos = err.sqlDetails?.cursorPosition ?? 0;
    const line = lineOf(clean, Math.max(0, pos - 1));
    const statement = clean.slice(Math.max(0, clean.lastIndexOf(';', pos - 1) + 1), clean.indexOf(';', pos) + 1 || undefined).trim();
    throw new DumpParseError(`${err.message ?? 'parse error'} (line ${line})`, line, statement);
  }
  const walker = newWalker(options, clean);
  // stmt_location and stmt_len are byte offsets into the UTF-8 source.
  const bytes = Buffer.from(clean, 'utf8');
  for (const s of result.stmts) {
    const start = s.stmt_location ?? 0; const len = s.stmt_len ?? bytes.length - start;
    const text = bytes.subarray(start, start + len + 1).toString('utf8');
    try {
      walkStatement(walker, s.stmt, text);
    } catch (e) {
      const statement = stripLeadingComments(text);
      const line = lineOf(clean, bytes.subarray(0, start).toString('utf8').length + text.indexOf(statement));
      throw new DumpParseError(`could not interpret statement: ${(e as Error).message ?? String(e)} (line ${line})`, line, statement);
    }
  }
  const name = options.databaseName ?? (/-- Name: (\S+); Type: DATABASE/.exec(sql)?.[1] ?? 'dump');
  return finish(walker, name);
}
