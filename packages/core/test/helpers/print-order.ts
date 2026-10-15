import { extractDump } from '../../src/index.ts';
const c = await extractDump('CREATE TABLE public.zz (id int); CREATE TABLE public."Zed" (id int); CREATE TABLE public.ab (id int); CREATE TABLE public.aa_x (id int);');
process.stdout.write(JSON.stringify(c.tables.map((t) => t.id)));
