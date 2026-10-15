import { defineCommand } from 'citty';
import { readFileSync } from 'node:fs';
import { buildDocumentFromCatalog, extractDump, extractLive, DumpParseError, type AnalyzeOptions, type ExtractOptions } from '@flowerd/core';
import { writeDocument, CliError, guarded } from '../io.ts';

const list = (v: unknown): string[] => (v === undefined ? [] : Array.isArray(v) ? v.map(String) : [String(v)]);

export default defineCommand({
  meta: { name: 'extract', description: 'Extract a schema document from a live database or a pg_dump --schema-only file' },
  args: {
    url: { type: 'string', description: 'Postgres connection string (or DATABASE_URL)' },
    dump: { type: 'string', description: 'Path to a pg_dump --schema-only file' },
    output: { type: 'string', alias: 'o', description: 'Output file (default: stdout)' },
    'include-schema': { type: 'string', description: 'Only these schemas (repeatable)' },
    'exclude-schema': { type: 'string', description: 'Skip these schemas (repeatable)' },
    'audit-pattern': { type: 'string', description: 'Regex for audit FK columns (repeatable)' },
    'hub-threshold': { type: 'string', description: 'Inbound FK count that marks a hub (default 8)' },
    name: { type: 'string', description: 'Database name to record (dump mode)' },
  },
  run: guarded(async (args: Record<string, unknown>) => {
    const url = (args['url'] as string | undefined) ?? process.env['DATABASE_URL'];
    const dump = args['dump'] as string | undefined;
    if (!!url === !!dump) throw new CliError('provide exactly one of --url (or DATABASE_URL) and --dump');
    const extract: ExtractOptions = { includeSchemas: list(args['include-schema']), excludeSchemas: list(args['exclude-schema']) };
    const analyzeOpts: AnalyzeOptions = {};
    const patterns = list(args['audit-pattern']);
    if (patterns.length) analyzeOpts.auditPatterns = patterns.map((p) => new RegExp(p, 'i'));
    if (args['hub-threshold']) analyzeOpts.hubThreshold = Number(args['hub-threshold']);
    const name = args['name'] as string | undefined;
    let catalog;
    try {
      catalog = dump
        ? await extractDump(readFileSync(dump, 'utf8'), { ...extract, ...(name ? { databaseName: name } : {}) })
        : await extractLive(url!, extract);
    } catch (e) {
      if (e instanceof DumpParseError) throw new CliError(`${e.message}\nline ${e.line}: ${e.statement}`);
      throw new CliError((e as Error).message.replace(/:\/\/[^@]+@/, '://***@'));
    }
    const doc = buildDocumentFromCatalog(catalog, analyzeOpts);
    const output = args['output'] as string | undefined;
    if (output) {
      writeDocument(output, doc);
      console.error(`wrote ${output}: ${doc.catalog.tables.length} tables, ${doc.analysis.relationships.length} relationships, ${doc.catalog.extraction.warnings.length} warnings`);
    } else process.stdout.write(JSON.stringify(doc) + '\n');
  }),
});
