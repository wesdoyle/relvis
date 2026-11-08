// The MCP server behind `verdant mcp`: the five context queries as tools over stdio, answering from a document that is
// reloaded when the file changes. Only the transport may write to stdout; every message of ours goes to stderr.
import { watch, watchFile, unwatchFile, type FSWatcher } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { ContextError, createContext, renderMarkdown, type ContextAnswer, type ContextOptions, type SchemaContext } from '@verdant/core';
import { contextErrorMessage, type Depth } from './contextArgs.ts';
import { siteUrlFor } from './discover.ts';
import { readDocument } from './io.ts';
import { CLI_VERSION } from './staticSite.ts';

/** How long after the last change event the document is re-read, so a burst of events costs one load. */
const RELOAD_DEBOUNCE_MS = 300;

/** The polling interval when fs.watch is unavailable for the file. */
const POLL_INTERVAL_MS = 500;

const log = (message: string): void => { console.error(message); };

/**
 * The document the server answers from, with its context. A reload builds a new context from a freshly read file and
 * swaps it in; the previous document is never modified (core builds its index over the document it was given). A
 * reload that fails keeps the previous context, so a half-finished or broken rewrite never takes the server down.
 */
export class DocumentHolder {
  ctx: SchemaContext;
  database: string;
  private watcher: FSWatcher | null = null;
  private polling = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(readonly path: string, private readonly base: () => ContextOptions) {
    ({ ctx: this.ctx, database: this.database } = this.load());
  }

  /** The options for one query: the base (now, staleness) plus the budget the call gave, if any. */
  options(budget: number | undefined): ContextOptions {
    return budget === undefined ? this.base() : { ...this.base(), budget };
  }

  private load(): { ctx: SchemaContext; database: string } {
    const doc = readDocument(this.path);
    const ctx = createContext(doc, { ...this.base(), siteUrl: siteUrlFor(this.path) });
    return { ctx, database: doc.catalog.database.name };
  }

  /** Starts watching the file; changes are debounced and then reloaded. */
  watch(): void {
    if (this.watcher || this.polling) return;
    const onChange = () => this.schedule();
    try {
      this.watcher = watch(this.path, onChange);
      this.watcher.on('error', () => { this.stopWatcher(); this.poll(onChange); });
    } catch {
      this.poll(onChange);
    }
  }

  private poll(onChange: () => void): void {
    this.polling = true;
    watchFile(this.path, { interval: POLL_INTERVAL_MS }, onChange);
    log(`polling ${this.path} for changes`);
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; this.reload(); }, RELOAD_DEBOUNCE_MS);
  }

  reload(): void {
    try {
      ({ ctx: this.ctx, database: this.database } = this.load());
      log(`reloaded ${this.path} (${this.database})`);
    } catch (e) {
      log(`kept the previous document; reload failed: ${(e as Error).message}`);
    }
    // An editor that replaces the file by rename leaves an inode watcher pointing at the old file; re-arm it on the path.
    if (this.watcher) {
      this.stopWatcher();
      this.watch();
    }
  }

  private stopWatcher(): void {
    this.watcher?.close();
    this.watcher = null;
  }

  /** Stops the watcher and any pending reload. */
  close(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.stopWatcher();
    if (this.polling) { unwatchFile(this.path); this.polling = false; }
  }
}

const USAGE = 'Call overview first to learn the clusters and hubs, then focus or path for the tables you need, and search when you do not know an id.';
const BUDGETED = 'Answers are budgeted views of the extracted schema; each ends with what was omitted and the query that fetches it, and links to the explorer view it describes. An answer may be complete yet exceed a small budget; an empty omitted list means nothing was left out. The --budget N in that footer is this tool\'s budget argument.';
const toolDescription = (answers: string, ...more: string[]) => [answers, ...more, USAGE, BUDGETED].join(' ');

const budget = z.number().int().min(1).optional().describe('Approximate token budget for the answer (default depends on the query)');

/** The shape of every answer, loosely typed so the SDK validates presence without duplicating core's types. */
const outputSchema = {
  provenance: z.record(z.string(), z.unknown()),
  query: z.object({ kind: z.string(), args: z.record(z.string(), z.unknown()) }),
  sections: z.array(z.unknown()),
  omitted: z.array(z.unknown()),
  explorerUrl: z.string(),
  tokens: z.number(),
  data: z.unknown().optional(),
};

type ToolResult = { content: { type: 'text'; text: string }[]; structuredContent?: Record<string, unknown>; isError?: true };

/**
 * Runs one query against the current context. A ContextError carries the CLI's message (with the nearest matches); any
 * other failure is reported by its message alone, never a stack, and nothing here has seen a credential.
 */
function respond(run: () => ContextAnswer): ToolResult {
  try {
    const answer = run();
    return { content: [{ type: 'text', text: renderMarkdown(answer) }], structuredContent: answer as unknown as Record<string, unknown> };
  } catch (e) {
    const text = e instanceof ContextError ? contextErrorMessage(e) : e instanceof Error ? e.message : String(e);
    return { content: [{ type: 'text', text }], isError: true };
  }
}

/** The server with the five tools; each call answers from whatever document the holder has at that moment. */
export function buildServer(holder: DocumentHolder): McpServer {
  const server = new McpServer({ name: 'verdant', version: CLI_VERSION });
  server.registerTool('overview', {
    title: 'Schema overview',
    description: toolDescription('Answers what the schema contains: schemas, clusters by importance, hub tables, junctions and a summary of the cleanup findings.'),
    inputSchema: { budget },
    outputSchema,
  }, ({ budget }) => respond(() => holder.ctx.overview(holder.options(budget))));
  server.registerTool('focus', {
    title: 'Focus on a table',
    description: toolDescription(
      'Answers what one table is: its columns, keys, indexes, the related tables within 1 to 3 relationship hops, and its findings.',
      'Related tables are grouped by hop; each relationship is listed once: under the table that holds the foreign key, or under the target when the focus table holds it.',
    ),
    inputSchema: {
      table: z.string().describe('Table id as schema.table'),
      depth: z.number().int().min(1).max(3).optional().describe('How many relationship hops to include: 1 (default), 2 or 3'),
      budget,
    },
    outputSchema,
  }, ({ table, depth, budget }) => respond(() => holder.ctx.focus(table, (depth ?? 1) as Depth, holder.options(budget))));
  server.registerTool('path', {
    title: 'Join path between two tables',
    description: toolDescription('Answers how two tables join: the shortest path through declared foreign keys, with equal-length alternatives and implied candidates when nothing is declared.'),
    inputSchema: { from: z.string().describe('Starting table id as schema.table'), to: z.string().describe('Destination table id as schema.table'), budget },
    outputSchema,
  }, ({ from, to, budget }) => respond(() => holder.ctx.path(from, to, holder.options(budget))));
  server.registerTool('search', {
    title: 'Search tables and columns',
    description: toolDescription('Answers which tables and columns match a name or fragment, so an unknown id can be found before focus, path or findings.'),
    inputSchema: { query: z.string().describe('Name or fragment to look for'), budget },
    outputSchema,
  }, ({ query, budget }) => respond(() => holder.ctx.search(query, holder.options(budget))));
  server.registerTool('findings', {
    title: 'Cleanup findings',
    description: toolDescription('Answers which cleanup findings apply to a table or a cluster, with severity, confidence and evidence.'),
    inputSchema: { subject: z.string().describe('Table id (schema.table) or cluster id (schema:name)'), budget },
    outputSchema,
  }, ({ subject, budget }) => respond(() => holder.ctx.findings(subject, holder.options(budget))));
  return server;
}

/** Serves over stdio until the client closes stdin or the process is told to stop, then releases the watcher. */
export async function serveStdio(holder: DocumentHolder): Promise<void> {
  holder.watch();
  const server = buildServer(holder);
  const transport = new StdioServerTransport();
  try {
    await server.connect(transport);
    await new Promise<void>((resolve) => {
      const stop = () => {
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
        process.stdin.off('end', stop);
        process.stdin.off('close', stop);
        process.stdout.off('error', stop);
        resolve();
      };
      // The transport reads stdin but does not watch for its end, so a client that only closes the pipe would leave
      // the server running; the protocol's own close (a transport error, an explicit close) is also a stop, and so is
      // a parent that closed its read end of stdout (EPIPE on the next write).
      server.server.onclose = stop;
      server.server.onerror = (e) => { log(`protocol error: ${e.message}`); };
      process.stdin.on('end', stop);
      process.stdin.on('close', stop);
      process.stdout.on('error', stop);
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
      // Announced only once every way of stopping is wired, so a parent that reacts to this line gets a clean exit.
      log(`serving ${holder.database} from ${holder.path}`);
    });
    await server.close();
  } finally {
    holder.close();
  }
}
