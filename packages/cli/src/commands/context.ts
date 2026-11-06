import { defineCommand } from 'citty';
import { ContextError, createContext, render, type ContextAnswer, type ContextOptions, type OutputFormat, type SchemaContext } from '@verdant/core';
import { connectionArgs, rejectPasswordFlag } from '../connection.ts';
import { loadContextDocument } from '../contextSource.ts';
import { siteUrlFor } from '../discover.ts';
import { CliError, guarded, readDocument } from '../io.ts';

const FORMATS: OutputFormat[] = ['text', 'md', 'json'];
type Depth = 1 | 2 | 3;

const sharedArgs = {
  schema: { type: 'string', description: 'Path to schema.json (default: $VERDANT_SCHEMA, ./verdant/schema.json, ./schema.json)' },
  format: { type: 'string', default: 'text', description: 'text | md | json' },
  budget: { type: 'string', description: 'Approximate token budget for the answer (default depends on the query)' },
  'stale-days': { type: 'string', description: 'Age in days after which the answer warns that the document is stale (default 7)' },
  live: { type: 'boolean', description: 'Extract from the database first (DATABASE_URL or PG* variables; connection flags imply this)' },
  ...connectionArgs('port'),
} as const;

type Args = Record<string, unknown> & { _: string[]; format: string };

interface Options { format: OutputFormat; budget?: number; staleDays?: number }

/** A flag given more than once arrives as an array; it is shown as typed so the message explains the rejection. */
const flagText = (v: unknown): string => (Array.isArray(v) ? v.join(' ') : String(v));

function positiveInteger(args: Args, flag: string): number | undefined {
  const v = args[flag];
  if (v === undefined) return undefined;
  const s = flagText(v);
  if (!/^\d+$/.test(s) || Number(s) < 1) throw new CliError(`invalid --${flag} "${s}": must be an integer >= 1`);
  return Number(s);
}

/** The output options, validated before anything reads a document or calls core (core does not validate a budget). */
function resolveOptions(args: Args): Options {
  const format = flagText(args.format);
  if (!FORMATS.includes(format as OutputFormat)) throw new CliError(`invalid --format "${format}": use text, md or json`);
  const options: Options = { format: format as OutputFormat };
  const budget = positiveInteger(args, 'budget');
  if (budget !== undefined) options.budget = budget;
  const staleDays = positiveInteger(args, 'stale-days');
  if (staleDays !== undefined) options.staleDays = staleDays;
  return options;
}

function depthOf(args: Args): Depth {
  const s = args['depth'] === undefined ? '1' : flagText(args['depth']);
  if (!/^[123]$/.test(s)) throw new CliError(`invalid --depth "${s}": use 1, 2 or 3`);
  return Number(s) as Depth;
}

/** citty binds the named positionals and keeps any extra ones silently; an extra one is almost always a typo. */
function rejectExtraPositionals(args: Args, expected: number): void {
  const extra = args._[expected];
  if (extra !== undefined) throw new CliError(`unexpected argument "${extra}"`);
}

/** Validates, finds and reads the document, runs one query and prints the answer in the chosen format. */
async function answer(args: Args, positionals: number, query: (ctx: SchemaContext, o: ContextOptions) => ContextAnswer): Promise<void> {
  const { format, budget, ...base } = resolveOptions(args);
  rejectExtraPositionals(args, positionals);
  rejectPasswordFlag(args);
  const path = await loadContextDocument(args, process.env, process.cwd());
  let doc;
  // A document that does not parse is a broken file, not a usage error, so it exits like a missing one.
  try { doc = readDocument(path); } catch (e) { throw e instanceof CliError ? new CliError(e.message, 1) : e; }
  const ctx = createContext(doc, { ...base, now: new Date().toISOString(), siteUrl: siteUrlFor(path) });
  let result: ContextAnswer;
  try { result = query(ctx, budget === undefined ? {} : { budget }); }
  catch (e) {
    if (!(e instanceof ContextError)) throw e;
    // An ambiguous cluster name already lists its candidates in the message; the suffix is for ids the message lacks.
    const unnamed = e.nearest.filter((id) => !e.message.includes(id));
    throw new CliError(unnamed.length ? `${e.message}; did you mean: ${e.nearest.join(', ')}` : e.message);
  }
  process.stdout.write(render(result, format));
}

const positional = (description: string) => ({ type: 'positional', required: true, description }) as const;

const overview = defineCommand({
  meta: { name: 'overview', description: 'The schema in words: schemas, clusters by importance, hubs, junctions, findings summary' },
  args: sharedArgs,
  run: guarded((args: Args) => answer(args, 0, (ctx, o) => ctx.overview(o))),
});

const focus = defineCommand({
  meta: { name: 'focus', description: 'One table: columns, keys, indexes, related tables within 1-3 hops, findings' },
  args: {
    table: positional('Table id as schema.table'),
    depth: { type: 'string', default: '1', description: 'How many relationship hops to include: 1, 2 or 3' },
    ...sharedArgs,
  },
  run: guarded((args: Args & { table: string }) => {
    const depth = depthOf(args);
    return answer(args, 1, (ctx, o) => ctx.focus(args.table, depth, o));
  }),
});

const path = defineCommand({
  meta: { name: 'path', description: 'The join path between two tables through declared foreign keys' },
  args: { from: positional('Starting table id as schema.table'), to: positional('Destination table id as schema.table'), ...sharedArgs },
  run: guarded((args: Args & { from: string; to: string }) => answer(args, 2, (ctx, o) => ctx.path(args.from, args.to, o))),
});

const search = defineCommand({
  meta: { name: 'search', description: 'Find tables and columns by name' },
  args: { query: positional('Name or fragment to look for'), ...sharedArgs },
  run: guarded((args: Args & { query: string }) => answer(args, 1, (ctx, o) => ctx.search(args.query, o))),
});

const findings = defineCommand({
  meta: { name: 'findings', description: 'Cleanup findings for a table or a cluster, with evidence' },
  args: { subject: positional('Table id (schema.table) or cluster id (schema:name)'), ...sharedArgs },
  run: guarded((args: Args & { subject: string }) => answer(args, 1, (ctx, o) => ctx.findings(args.subject, o))),
});

export default defineCommand({
  meta: { name: 'context', description: 'Answer questions about a schema for an agent or a prompt' },
  subCommands: { overview, focus, path, search, findings },
});
