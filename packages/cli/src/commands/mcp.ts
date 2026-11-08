import { defineCommand } from 'citty';
import { rejectPasswordFlag } from '../connection.ts';
import { positiveInteger } from '../contextArgs.ts';
import { documentArgs, loadContextDocument } from '../contextSource.ts';
import { guarded } from '../io.ts';
import { DocumentHolder, serveStdio } from '../mcpServer.ts';

type Args = Record<string, unknown> & { _: string[] };

export default defineCommand({
  meta: { name: 'mcp', description: 'Run an MCP server over stdio that answers overview, focus, path, search and findings from the schema document' },
  args: documentArgs,
  run: guarded(async (args: Args) => {
    // Everything is validated before the document is found or a database is read.
    const staleDays = positiveInteger(args, 'stale-days');
    rejectPasswordFlag(args);
    const path = await loadContextDocument(args, process.env, process.cwd());
    const holder = new DocumentHolder(path, () => ({ now: new Date().toISOString(), ...(staleDays ? { staleDays } : {}) }));
    await serveStdio(holder);
  }),
});
