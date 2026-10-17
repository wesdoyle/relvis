import { defineCommand } from 'citty';
import { readFileSync } from 'node:fs';
import { buildDocumentFromCatalog, extractDump, extractLiveWithStats, DumpParseError, type AnalyzeOptions, type ExtractOptions, type Stats } from '@flowerd/core';
import { writeDocument, CliError, guarded } from '../io.ts';
import { connectionArgs, connectionFailure, connectionFromArgs, connectionRequested, hasConnectionFlags, printNotice } from '../connection.ts';

const list = (v: unknown): string[] => (v === undefined ? [] : Array.isArray(v) ? v.map(String) : [String(v)]);

export default defineCommand({
  meta: { name: 'extract', description: 'Extract a schema document from a live database or a pg_dump --schema-only file' },
  args: {
    ...connectionArgs('port'),
    dump: { type: 'string', description: 'Path to a pg_dump --schema-only file' },
    output: { type: 'string', alias: 'o', description: 'Output file (default: stdout)' },
    'include-schema': { type: 'string', description: 'Only these schemas (repeatable)' },
    'exclude-schema': { type: 'string', description: 'Skip these schemas (repeatable)' },
    'audit-pattern': { type: 'string', description: 'Regex for audit FK columns (repeatable)' },
    'hub-threshold': { type: 'string', description: 'Inbound FK count that marks a hub (default 8)' },
    // citty (mri) parses --no-stats as stats=false, so the flag is declared as its positive form; help shows it as
    // --no-stats because the default is true, hence the negative description.
    stats: { type: 'boolean', default: true, description: 'Do not read usage statistics (live mode); findings then use structure only' },
    'unused-days': { type: 'string', description: 'Days without use before an object counts as unused (default 90)' },
    'min-window-days': { type: 'string', description: 'Statistics window below which usage findings get low confidence (default 30)' },
    name: { type: 'string', description: 'Database name to record (dump mode)' },
  },
  run: guarded(async (args: Record<string, unknown>) => {
    const dump = args['dump'] as string | undefined;
    if (dump && args['url']) throw new CliError('provide exactly one of --url and --dump');
    if (dump && hasConnectionFlags(args)) throw new CliError('connection flags cannot be combined with --dump');
    if (!dump && !connectionRequested(args, process.env)) throw new CliError('provide --url (or DATABASE_URL), connection flags such as --host (or PG* variables), or --dump');
    // Validated (and any password read) before anything else happens.
    const conn = dump ? null : await connectionFromArgs(args, process.env, 'port');
    const extract: ExtractOptions = { includeSchemas: list(args['include-schema']), excludeSchemas: list(args['exclude-schema']) };
    const analyzeOpts: AnalyzeOptions = {};
    const patterns = list(args['audit-pattern']);
    if (patterns.length) {
      analyzeOpts.auditPatterns = patterns.map((p) => {
        try { return new RegExp(p, 'i'); }
        catch (e) { throw new CliError(`invalid --audit-pattern "${p}": ${(e as Error).message}`); }
      });
    }
    const hub = args['hub-threshold'];
    if (hub !== undefined) {
      const n = Number(hub);
      if (!Number.isInteger(n) || n < 1) throw new CliError(`invalid --hub-threshold "${String(hub)}": must be an integer >= 1`);
      analyzeOpts.hubThreshold = n;
    }
    for (const [flag, key] of [['unused-days', 'unusedDays'], ['min-window-days', 'minWindowDays']] as const) {
      const v = args[flag];
      if (v === undefined) continue;
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1) throw new CliError(`invalid --${flag} "${String(v)}": must be an integer >= 1`);
      analyzeOpts[key] = n;
    }
    const stats = args['stats'] !== false;
    if (dump && (!stats || args['unused-days'] !== undefined || args['min-window-days'] !== undefined)) {
      console.error('notice: --no-stats, --unused-days and --min-window-days have no effect on dump extraction (usage statistics come only from a live database)');
    }
    const name = args['name'] as string | undefined;
    let catalog; let collected: Stats | null = null;
    try {
      if (dump) catalog = await extractDump(readFileSync(dump, 'utf8'), { ...extract, ...(name ? { databaseName: name } : {}) });
      else ({ catalog, stats: collected } = await extractLiveWithStats(conn!, { ...extract, stats, onNotice: printNotice }));
    } catch (e) {
      if (e instanceof DumpParseError) throw new CliError(`${e.message}\nline ${e.line}: ${e.statement}`);
      throw connectionFailure(e);
    }
    const doc = buildDocumentFromCatalog(catalog, analyzeOpts, collected);
    const output = args['output'] as string | undefined;
    if (output) {
      writeDocument(output, doc);
      console.error(`wrote ${output}: ${doc.catalog.tables.length} tables, ${doc.analysis.relationships.length} relationships, ${doc.catalog.extraction.warnings.length} warnings, ${doc.analysis.findings.length} findings`);
    } else process.stdout.write(JSON.stringify(doc) + '\n');
  }),
});
