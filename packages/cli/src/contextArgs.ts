// Argument parsing and error text shared by the context command and the MCP server, so both print the same messages.
import type { ContextError } from '@verdant/core';
import { CliError } from './io.ts';

export type Depth = 1 | 2 | 3;

/** A flag given more than once arrives as an array; it is shown as typed so the message explains the rejection. */
export const flagText = (v: unknown): string => (Array.isArray(v) ? v.join(' ') : String(v));

/** The value of an integer flag that must be at least 1; undefined when the flag was not given. */
export function positiveInteger(args: Record<string, unknown>, flag: string): number | undefined {
  const v = args[flag];
  if (v === undefined) return undefined;
  const s = flagText(v);
  if (!/^\d+$/.test(s) || Number(s) < 1) throw new CliError(`invalid --${flag} "${s}": must be an integer >= 1`);
  return Number(s);
}

/** The focus depth: 1 unless --depth says 2 or 3. */
export function depthOf(args: Record<string, unknown>): Depth {
  const s = args['depth'] === undefined ? '1' : flagText(args['depth']);
  if (!/^[123]$/.test(s)) throw new CliError(`invalid --depth "${s}": use 1, 2 or 3`);
  return Number(s) as Depth;
}

/** The core message plus the nearest matches, so the caller can correct itself in one step. An error whose message
 * already lists them (an ambiguous cluster name) does not repeat them. */
export function contextErrorMessage(e: ContextError): string {
  return !e.listed && e.nearest.length ? `${e.message}; did you mean: ${e.nearest.join(', ')}` : e.message;
}
