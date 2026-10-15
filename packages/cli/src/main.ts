import { defineCommand, runMain } from 'citty';
import extract from './commands/extract.ts';
import analyze from './commands/analyze.ts';
import { fail } from './io.ts';

const main = defineCommand({ meta: { name: 'flowerd', version: '0.1.0', description: 'PostgreSQL ERD explorer' }, subCommands: { extract, analyze } });

process.on('unhandledRejection', (e) => { fail(e); });
runMain(main).catch(fail);
