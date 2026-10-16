import { defineCommand } from 'citty';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { readDocument, writeDocument, guarded, CliError } from '../io.ts';
import { explorerDir, nuxtBin } from '../explorer.ts';
import { checkOutputDir, emptyDir, finalizeStaticSite } from '../staticSite.ts';

export default defineCommand({
  meta: { name: 'build', description: 'Generate a static explorer site from a schema document' },
  args: {
    schema: { type: 'string', required: true, description: 'Path to schema.json' },
    output: { type: 'string', alias: 'o', default: 'dist', description: 'Output directory (emptied first)' },
  },
  run: guarded((args: { schema: string; output: string }) => {
    const doc = readDocument(args.schema);
    const dir = explorerDir(); const out = resolve(args.output);
    checkOutputDir(out, { cwd: process.cwd(), explorer: dir });
    const nuxt = nuxtBin(dir);
    // The document is served from the explorer's public/ only for the duration of the build; whatever was there
    // (the committed sample) is put back byte for byte, whether or not the build succeeds.
    const target = join(dir, 'public', 'schema.json');
    const original = existsSync(target) ? readFileSync(target) : null;
    try {
      mkdirSync(dirname(target), { recursive: true });
      writeDocument(target, doc);
      // Nuxt's progress output goes to stderr so stdout stays clean.
      const r = spawnSync(process.execPath, [nuxt, 'generate'], {
        cwd: dir, stdio: ['ignore', 2, 2],
        env: { ...process.env, NUXT_PUBLIC_MODE: 'static', FLOWERD_SINGLE_BUNDLE: '1' },
      });
      if (r.error || r.status !== 0) throw new CliError(`nuxt generate failed${r.error ? `: ${r.error.message}` : ''}`, 1);
    } finally {
      if (original) writeFileSync(target, original); else rmSync(target, { force: true });
    }
    mkdirSync(out, { recursive: true }); emptyDir(out);
    cpSync(join(dir, '.output', 'public'), out, { recursive: true });
    try { finalizeStaticSite(out, doc); }
    catch (e) { throw new CliError(`cannot make the generated site relocatable: ${(e as Error).message}`, 1); }
    console.error(`wrote ${out} (open ${join(out, 'index.html')} or host the folder)`);
  }),
});
