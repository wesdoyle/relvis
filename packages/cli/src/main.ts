import { defineCommand, runMain } from 'citty';
import extract from './commands/extract.ts';
import analyze from './commands/analyze.ts';
import build from './commands/build.ts';
import serve from './commands/serve.ts';
import check from './commands/check.ts';
import { fail } from './io.ts';

const main = defineCommand({ meta: { name: 'flowerd', version: '0.1.0', description: 'PostgreSQL ERD explorer' }, subCommands: { extract, analyze, build, serve, check } });

process.on('unhandledRejection', (e) => { fail(e); });
runMain(main).catch(fail);
