import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, parse, relative, resolve } from 'node:path';
import { CliError } from './io.ts';

/**
 * Post-processing that makes `nuxt generate` output relocatable: it must work at a host root, under any subpath, and
 * opened from disk (file://). Chromium gives file:// pages an opaque origin, which blocks module scripts, `crossorigin`
 * stylesheets and fetch(); classic scripts, plain stylesheets, fonts and Blob workers still load. The explorer is
 * built (FLOWERD_SINGLE_BUNDLE=1) as one classic IIFE script and one stylesheet, and this rewrites index.html to
 * load them by relative URL.
 */
export function relocateIndexHtml(html: string): string {
  let h = html.replace(/<script type="importmap">[\s\S]*?<\/script>/g, '').replace(/<link rel="(?:modulepreload|prefetch|preload)"[^>]*>/g, '');
  const entries = [...h.matchAll(/<script type="module" src="([^"]+)"[^>]*><\/script>/g)];
  if (entries.length !== 1) throw new Error(`expected one entry script in the generated index.html, found ${entries.length}`);
  const [tag, src] = entries[0] as unknown as [string, string];
  // schema.js runs first (synchronously) so the app finds window.__FLOWERD_SCHEMA__; the app is deferred until the
  // document, including Nuxt's inline config script at the end of <body>, has been parsed.
  h = h.replace(tag, `<script src="./schema.js"></script><script defer src="${relativeAsset(src)}"></script>`);
  h = h.replace(/<link rel="stylesheet" href="([^"]+)"[^>]*>/g, (_m, href: string) => `<link rel="stylesheet" href="${relativeAsset(href)}">`);
  // Nuxt's runtime config: baseURL is the router base, so it becomes the directory index.html was loaded from (every
  // view is a query on the root route, so that is all the relocation the router needs). Runtime asset URLs are
  // cdnURL || baseURL plus buildAssetsDir; make those page-relative too.
  const app = /app:\{baseURL:"\/",(buildId:"[^"]*",)?buildAssetsDir:"\/assets\/",cdnURL:""\}/;
  if (!app.test(h)) throw new Error('the generated index.html has no recognisable Nuxt app config');
  h = h.replace(app, (_m, id: string | undefined) => `app:{baseURL:${PAGE_DIRECTORY},${id ?? ''}buildAssetsDir:"assets/",cdnURL:"./"}`);
  const absolute = h.match(/["'(=]\/assets\/[^"')\s>]*/);
  if (absolute) throw new Error(`the generated index.html still has an absolute asset reference: ${absolute[0].slice(1)}`);
  if (/type="module"|\scrossorigin/.test(h)) throw new Error('the generated index.html still loads a module script or a crossorigin resource');
  return h;
}

/** JS expression: the directory of the current page, with a trailing slash (`/`, `/docs/schema/`, `/Users/me/site/`). */
export const PAGE_DIRECTORY = 'location.pathname.replace(/[^/]*$/,"")||"/"';

function relativeAsset(url: string): string {
  return url.startsWith('/') ? `.${url}` : url;
}

/**
 * schema.js: the document as a classic script, for pages opened from disk, where fetch('./schema.json') is blocked.
 * `<` is escaped so the text can never close a script element or open an HTML comment, even if inlined.
 */
export function schemaScript(doc: unknown): string {
  return `window.__FLOWERD_SCHEMA__ = ${JSON.stringify(doc).replace(/</g, '\\u003c')};\n`;
}

function contains(parent: string, child: string): boolean {
  const r = relative(parent, child);
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
}

/**
 * `flowerd build` empties its output directory (no stale hashed assets survive a rebuild). Refuse directories where
 * that would destroy something that is not a previous build.
 */
export function checkOutputDir(out: string, ctx: { cwd: string; explorer: string }): void {
  const dir = resolve(out);
  const refuse = (why: string) => { throw new CliError(`refusing to use ${dir} as the output directory: ${why}`); };
  if (dir === parse(dir).root) refuse('it is the root directory');
  if (dir === resolve(homedir())) refuse('it is the home directory');
  if (contains(dir, resolve(ctx.cwd))) refuse('it contains the working directory');
  if (contains(dir, ctx.explorer) || contains(ctx.explorer, dir)) refuse('it overlaps the explorer package');
  if (!existsSync(dir)) return;
  if (!statSync(dir).isDirectory()) refuse('it is not a directory');
  const entries = readdirSync(dir);
  if (entries.length > 0 && !(entries.includes('index.html') && entries.includes('schema.json')))
    refuse('it is not empty and does not look like a previous flowerd build (index.html and schema.json); it would be emptied');
}

/** Removes everything inside `dir`, keeping the directory itself. */
export function emptyDir(dir: string): void {
  for (const name of readdirSync(dir)) rmSync(join(dir, name), { recursive: true, force: true });
}

/** Rewrites a copied `nuxt generate` output in place: relocatable index.html, schema.js, no SPA fallback pages. */
export function finalizeStaticSite(out: string, doc: unknown): void {
  const index = join(out, 'index.html');
  writeFileSync(index, relocateIndexHtml(readFileSync(index, 'utf8')));
  writeFileSync(join(out, 'schema.js'), schemaScript(doc));
  // 200.html/404.html are SPA fallbacks with absolute asset paths; every view is a query on index.html, so a static
  // host never needs them.
  for (const name of ['200.html', '404.html']) rmSync(join(out, name), { force: true });
}
