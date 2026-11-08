import { defineCommand, runMain } from 'citty';
import extract from './commands/extract.ts';
import analyze from './commands/analyze.ts';
import build from './commands/build.ts';
import serve from './commands/serve.ts';
import findings from './commands/findings.ts';
import check from './commands/check.ts';
import context from './commands/context.ts';
import mcp from './commands/mcp.ts';
import { fail } from './io.ts';

const main = defineCommand({ meta: { name: 'verdant', version: '0.1.0', description: 'PostgreSQL ERD explorer' }, subCommands: { extract, analyze, build, serve, check, findings, context, mcp } });

process.on('unhandledRejection', (e) => { fail(e); });
runMain(main).catch(fail);
