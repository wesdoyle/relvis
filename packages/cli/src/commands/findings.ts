import { defineCommand } from 'citty';
import { formatFindingsMarkdown, formatFindingsText, type Severity } from '@flowerd/core';
import { readDocument, guarded, CliError } from '../io.ts';

const SEV = ['low', 'medium', 'high'] as const;
export default defineCommand({
  meta: { name: 'findings', description: 'Print cleanup findings for a schema document' },
  args: {
    schema: { type: 'string', required: true, description: 'Path to schema.json' },
    format: { type: 'string', default: 'text', description: 'text | md | json' },
    category: { type: 'string', default: 'cleanup', description: 'Finding category (cleanup)' },
    'min-severity': { type: 'string', default: 'low', description: 'low | medium | high' },
  },
  run: guarded((args: { schema: string; format: string; category: string; 'min-severity': string }) => {
    if (!['text', 'md', 'json'].includes(args.format)) throw new CliError(`invalid --format "${args.format}": use text, md or json`);
    if (args.category !== 'cleanup') throw new CliError(`invalid --category "${args.category}": only "cleanup" exists so far`);
    if (!SEV.includes(args['min-severity'] as Severity)) throw new CliError(`invalid --min-severity "${args['min-severity']}": use low, medium or high`);
    const doc = readDocument(args.schema);
    const minSeverity = args['min-severity'] as Severity;
    if (args.format === 'json') {
      // Severity order here is low < medium < high, the reverse of the formatter's rank; compare by position in SEV.
      const rows = doc.analysis.findings.filter((f) => f.category === 'cleanup' && SEV.indexOf(f.severity) >= SEV.indexOf(minSeverity));
      process.stdout.write(JSON.stringify(rows, null, 2) + '\n');
    } else process.stdout.write((args.format === 'md' ? formatFindingsMarkdown(doc, { minSeverity }) : formatFindingsText(doc, { minSeverity })) + '\n');
  }),
});
