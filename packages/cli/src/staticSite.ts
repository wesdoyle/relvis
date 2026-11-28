import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, relative, resolve } from 'node:path';
import { CliError } from './io.ts';

/**
 * Makes `nuxt generate` output relocatable: a host root, any subpath, or file://. Chromium gives file:// pages an
 * opaque origin, which blocks module scripts, `crossorigin` stylesheets and fetch(), so the explorer is built
 * (VERDANT_SINGLE_BUNDLE=1) as one classic IIFE script and one stylesheet, loaded here by relative URL.
 */
export function relocateIndexHtml(html: string): string {
  let h = html.replace(/<script type="importmap">[\s\S]*?<\/script>/g, '').replace(/<link rel="(?:modulepreload|prefetch|preload)"[^>]*>/g, '');
  const entries = [...h.matchAll(/<script type="module" src="([^"]+)"[^>]*><\/script>/g)];
  if (entries.length !== 1) throw new Error(`expected one entry script in the generated index.html, found ${entries.length}`);
  const [tag, src] = entries[0] as unknown as [string, string];
  // schema.js runs first so the app finds window.__VERDANT_SCHEMA__; the app is deferred until Nuxt's inline config
  // script at the end of <body> has been parsed.
  h = h.replace(tag, `<script src="./schema.js"></script><script defer src="${relativeAsset(src)}"></script>`);
  h = h.replace(/<link rel="stylesheet" href="([^"]+)"[^>]*>/g, (_m, href: string) => `<link rel="stylesheet" href="${relativeAsset(href)}">`);
  // baseURL is the router base, so it becomes the directory index.html was loaded from (every view is a query on the
  // root route). Runtime asset URLs are cdnURL || baseURL plus buildAssetsDir; those become page-relative too.
  const app = /app:\{baseURL:"\/",(buildId:"[^"]*",)?buildAssetsDir:"\/assets\/",cdnURL:""\}/;
  if (!app.test(h)) throw new Error('the generated index.html has no recognizable Nuxt app config');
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
 * The document as a classic script, for pages opened from disk where fetch('./schema.json') is blocked. `<` is escaped
 * so the text can never close a script element, even if inlined.
 */
export function schemaScript(doc: unknown): string {
  return `window.__VERDANT_SCHEMA__ = ${JSON.stringify(doc).replace(/</g, '\\u003c')};\n`;
}

function contains(parent: string, child: string): boolean {
  const r = relative(parent, child);
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
}

/** The canonical form of a path: symlinks resolved for the part that exists (macOS /tmp is /private/tmp). */
function canonical(path: string): string {
  const p = resolve(path);
  if (existsSync(p)) return realpathSync(p);
  const parent = dirname(p);
  return parent === p ? p : join(canonical(parent), basename(p));
}

/** Written into every build's output directory; only a directory holding a valid one is ever emptied. */
export const MARKER = '.verdant-build';
export const CLI_VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

export function markerText(): string {
  return JSON.stringify({ tool: 'verdant', version: CLI_VERSION }) + '\n';
}

function hasMarker(dir: string): boolean {
  try {
    const m = JSON.parse(readFileSync(join(dir, MARKER), 'utf8')) as { tool?: unknown };
    return m !== null && typeof m === 'object' && m.tool === 'verdant';
  } catch { return false; }
}

/**
 * `verdant build` empties its output directory, so refuse any directory where that could destroy something other than
 * a previous build: non-empty without a marker, or (after resolving symlinks) the root, home or working directory, a
 * parent of the working directory, or anything overlapping the explorer package.
 */
export function checkOutputDir(out: string, ctx: { cwd: string; explorer: string }): void {
  const refuse = (why: string) => { throw new CliError(`refusing to use ${resolve(out)} as the output directory: ${why}`); };
  // A dangling symlink (`-o` itself or an ancestor) cannot be created as a directory; catch it before the slow
  // generate step by walking up to the first path that exists.
  for (let p = resolve(out); ; p = dirname(p)) {
    let st: ReturnType<typeof lstatSync> | null = null; try { st = lstatSync(p); } catch { /* missing: go up */ }
    if (st) { if (st.isSymbolicLink() && !existsSync(p)) refuse(`${p} is a symbolic link to ${readlinkSync(p)}, which does not exist`); break; }
    if (dirname(p) === p) break;
  }
  const dir = canonical(out);
  if (dir === parse(dir).root) refuse('it is the root directory');
  if (dir === canonical(homedir())) refuse('it is the home directory');
  if (contains(dir, canonical(ctx.cwd))) refuse('it contains the working directory');
  const explorer = canonical(ctx.explorer);
  if (contains(dir, explorer) || contains(explorer, dir)) refuse('it overlaps the explorer package');
  if (!existsSync(dir)) return;
  if (!statSync(dir).isDirectory()) refuse('it is not a directory');
  if (readdirSync(dir).length > 0 && !hasMarker(dir))
    refuse(`it is not empty and has no ${MARKER} marker from a previous verdant build, and it would be emptied`);
}

/** Creates or empties the output directory and writes the marker before anything is copied, so an interrupted build
 * leaves a directory the next build may empty again. */
export function prepareOutputDir(dir: string): void {
  mkdirSync(dir, { recursive: true }); emptyDir(dir);
  writeFileSync(join(dir, MARKER), markerText());
}

/** Removes everything inside `dir`, keeping the directory itself. */
export function emptyDir(dir: string): void {
  for (const name of readdirSync(dir)) rmSync(join(dir, name), { recursive: true, force: true });
}

/** Rewrites a copied `nuxt generate` output in place: relocatable index.html, the user's document as schema.json and
 * schema.js (replacing the explorer's sample from public/), the build marker, no SPA fallback pages. */
export function finalizeStaticSite(out: string, doc: unknown): void {
  const index = join(out, 'index.html');
  writeFileSync(index, relocateIndexHtml(readFileSync(index, 'utf8')));
  writeFileSync(join(out, 'schema.json'), JSON.stringify(doc) + '\n');
  writeFileSync(join(out, 'schema.js'), schemaScript(doc));
  writeFileSync(join(out, MARKER), markerText());
  // The SPA fallbacks carry absolute asset paths; every view is a query on index.html, so a static host never needs
  // them.
  for (const name of ['200.html', '404.html']) rmSync(join(out, name), { force: true });
}
