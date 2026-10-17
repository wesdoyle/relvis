import { defineCommand } from 'citty';
import { cpSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readDocument, guarded, CliError } from '../io.ts';
import { explorerDir, nuxtBin } from '../explorer.ts';
import { runChild } from '../proc.ts';
import { activeNuxtLock, lockMessage } from '../nuxtLock.ts';
import { checkOutputDir, finalizeStaticSite, prepareOutputDir } from '../staticSite.ts';

export default defineCommand({
  meta: { name: 'build', description: 'Generate a static explorer site from a schema document' },
  args: {
    schema: { type: 'string', required: true, description: 'Path to schema.json' },
    output: { type: 'string', alias: 'o', default: 'dist', description: 'Output directory (emptied first; must be new, empty or a previous build)' },
  },
  run: guarded(async (args: { schema: string; output: string }) => {
    const doc = readDocument(args.schema);
    const dir = explorerDir(); const out = resolve(args.output);
    checkOutputDir(out, { cwd: process.cwd(), explorer: dir });
    const nuxt = nuxtBin(dir);
    // Nuxt refuses to build while another build (or dev server) of the explorer holds its lock; say so up front.
    const held = activeNuxtLock(dir);
    if (held) throw new CliError(lockMessage(dir, held), 1);
    // With ssr: false the generated site does not depend on the document, so the build never writes into the
    // explorer package: the document goes straight into the output directory afterwards.
    const r = await runChild(process.execPath, [nuxt, 'generate'], {
      cwd: dir, stdout: 'stderr',
      env: { ...process.env, NUXT_PUBLIC_MODE: 'static', VERDANT_SINGLE_BUNDLE: '1' },
    });
    if (r.interrupted) throw new CliError('interrupted', r.code);
    if (r.code !== 0) {
      // A build that started after the check above can still win the lock first.
      const lock = activeNuxtLock(dir);
      throw new CliError(lock ? lockMessage(dir, lock) : 'nuxt generate failed', 1);
    }
    const site = join(dir, '.output', 'public');
    if (!existsSync(join(site, 'index.html'))) throw new CliError(`nuxt generate wrote no ${join(site, 'index.html')}`, 1);
    prepareOutputDir(out);
    cpSync(site, out, { recursive: true });
    try { finalizeStaticSite(out, doc); }
    catch (e) { throw new CliError(`cannot make the generated site relocatable: ${(e as Error).message}`, 1); }
    console.error(`wrote ${out} (open ${join(out, 'index.html')} or host the folder)`);
  }),
});
