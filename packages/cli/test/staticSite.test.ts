import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { runInNewContext } from 'node:vm';
import { checkOutputDir, markerText, MARKER, prepareOutputDir, relocateIndexHtml, schemaScript } from '../src/staticSite.ts';
import { CliError } from '../src/io.ts';

// The shape `nuxt generate` writes for this app with VERDANT_SINGLE_BUNDLE=1 (one script, one stylesheet).
const generated = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>verdant</title>'
  + '<script type="importmap">{"imports":{"#entry":"/assets/App1.js"}}</script>'
  + '<script>try{var t=localStorage.getItem(\'verdant:theme\')}catch(e){}</script>'
  + '<link rel="stylesheet" href="/assets/style.X1.css" crossorigin>'
  + '<link rel="modulepreload" as="script" crossorigin href="/assets/App1.js">'
  + '<script type="module" src="/assets/App1.js" crossorigin></script>'
  + '<link rel="prefetch" as="script" crossorigin href="/assets/Other.js"></head>'
  + '<body><div id="__nuxt"></div><div id="teleports"></div>'
  + '<script>window.__NUXT__={};window.__NUXT__.config={public:{mode:"static"},app:{baseURL:"/",buildId:"b",buildAssetsDir:"/assets/",cdnURL:""}}</script>'
  + '</body></html>';

describe('relocateIndexHtml', () => {
  const out = relocateIndexHtml(generated);
  it('leaves no absolute /assets/ reference', () => { expect(out).not.toMatch(/["'(=]\/assets\//); });
  it('loads the app as a deferred classic script after schema.js, with no module scripts or preloads', () => {
    expect(out).toContain('<script src="./schema.js"></script><script defer src="./assets/App1.js"></script>');
    expect(out).not.toMatch(/type="module"|importmap|modulepreload|rel="prefetch"/);
  });
  it('links the stylesheet relatively without crossorigin (file:// pages have an opaque origin)', () => {
    expect(out).toContain('<link rel="stylesheet" href="./assets/style.X1.css">'); expect(out).not.toMatch(/crossorigin/);
  });
  it('sets the Nuxt router base to the directory the page was loaded from, and asset URLs relative to it', () => {
    const config = /<script>(window\.__NUXT__=[\s\S]*?)<\/script>/.exec(out)?.[1] ?? '';
    const appFor = (pathname: string) => {
      const window: { __NUXT__?: { config: { app: Record<string, string> } } } = {};
      runInNewContext(config, { window, location: { pathname } });
      return window.__NUXT__!.config.app;
    };
    expect(appFor('/')).toMatchObject({ baseURL: '/', buildAssetsDir: 'assets/', cdnURL: './', buildId: 'b' });
    expect(appFor('/index.html').baseURL).toBe('/');
    expect(appFor('/docs/schema/').baseURL).toBe('/docs/schema/');
    expect(appFor('/docs/schema/index.html').baseURL).toBe('/docs/schema/');
    expect(appFor('/Users/me/my%20site/index.html').baseURL).toBe('/Users/me/my%20site/');
  });
  it('keeps the theme script and app mount point', () => { expect(out).toContain('verdant:theme'); expect(out).toContain('<div id="__nuxt"></div>'); });
  it('refuses output it does not recognise', () => {
    expect(() => relocateIndexHtml(generated.replace(/<script type="module"[^>]*><\/script>/, ''))).toThrow(/entry script/);
    expect(() => relocateIndexHtml(generated + '<img src="/assets/x.png">')).toThrow(/absolute/);
    expect(() => relocateIndexHtml(generated.replace('baseURL:"/"', 'baseURL:"/x/"'))).toThrow(/app config/);
  });
});

describe('schemaScript', () => {
  it('sets window.__VERDANT_SCHEMA__ and escapes </script> and <!--', () => {
    const doc = { version: 1, note: '</script><!-- x -->', u: ' ' };
    const js = schemaScript(doc);
    expect(js).not.toMatch(/<\/script|<!--/i);
    const window: Record<string, unknown> = {};
    runInNewContext(js, { window });
    expect(window['__VERDANT_SCHEMA__']).toEqual(doc);
  });
});

describe('checkOutputDir', () => {
  const ctx = { cwd: '/work/project', explorer: '/opt/verdant/apps/explorer' };
  const base = mkdtempSync(join(tmpdir(), 'verdant-out-'));
  it('accepts a missing, empty or marked previous-build directory', () => {
    expect(() => checkOutputDir(join(base, 'missing'), ctx)).not.toThrow();
    mkdirSync(join(base, 'empty')); expect(() => checkOutputDir(join(base, 'empty'), ctx)).not.toThrow();
    mkdirSync(join(base, 'prev')); writeFileSync(join(base, 'prev', 'index.html'), ''); writeFileSync(join(base, 'prev', MARKER), markerText());
    expect(() => checkOutputDir(join(base, 'prev'), ctx)).not.toThrow();
  });
  it('refuses a non-empty directory without a valid marker, even one that looks like a site', () => {
    mkdirSync(join(base, 'docs')); writeFileSync(join(base, 'docs', 'notes.md'), 'x');
    expect(() => checkOutputDir(join(base, 'docs'), ctx)).toThrow(/no \.verdant-build marker/);
    mkdirSync(join(base, 'site'));
    for (const f of ['index.html', 'schema.json', 'other.txt']) writeFileSync(join(base, 'site', f), 'x');
    expect(() => checkOutputDir(join(base, 'site'), ctx)).toThrow(CliError);
    writeFileSync(join(base, 'site', MARKER), '{"tool":"something-else"}');
    expect(() => checkOutputDir(join(base, 'site'), ctx)).toThrow(CliError);
    writeFileSync(join(base, 'site', MARKER), 'not json');
    expect(() => checkOutputDir(join(base, 'site'), ctx)).toThrow(CliError);
  });
  it('resolves symlinks before the safety checks', () => {
    const link = join(base, 'home-link'); symlinkSync(homedir(), link);
    expect(() => checkOutputDir(link, ctx)).toThrow(/home directory/);
    const cwdLink = join(base, 'cwd-link'); mkdirSync(join(base, 'work', 'project'), { recursive: true }); symlinkSync(join(base, 'work'), cwdLink);
    expect(() => checkOutputDir(cwdLink, { ...ctx, cwd: join(base, 'work', 'project') })).toThrow(/working directory/);
  });
  it('refuses a dangling symlink up front (the build would fail only after generating)', () => {
    const link = join(base, 'dangling'); symlinkSync(join(base, 'nowhere', 'site'), link);
    expect(() => checkOutputDir(link, ctx)).toThrow(/symbolic link to .*does not exist/);
    expect(() => checkOutputDir(join(link, 'sub', 'site'), ctx)).toThrow(/dangling is a symbolic link to .*does not exist/);
  });
  it('prepareOutputDir empties the directory and marks it at once, so an interrupted copy stays rebuildable', () => {
    const dir = join(base, 'prep'); mkdirSync(dir); writeFileSync(join(dir, MARKER), markerText()); writeFileSync(join(dir, 'old.js'), 'x');
    prepareOutputDir(dir);
    expect(readdirSync(dir)).toEqual([MARKER]);
    writeFileSync(join(dir, 'partial.js'), 'x'); // a copy interrupted part-way
    expect(() => checkOutputDir(dir, ctx)).not.toThrow();
    prepareOutputDir(join(base, 'prep-new', 'nested'));
    expect(readdirSync(join(base, 'prep-new', 'nested'))).toEqual([MARKER]);
  });
  it('writes a marker naming the tool and version', () => {
    expect(JSON.parse(markerText())).toMatchObject({ tool: 'verdant', version: expect.any(String) });
  });
  it('refuses the working directory, its ancestors, the home and root directories, and the explorer', () => {
    for (const d of ['/work/project', '/work', parse(process.cwd()).root, homedir(), '/opt/verdant/apps/explorer', '/opt/verdant/apps/explorer/public', '/opt/verdant'])
      expect(() => checkOutputDir(d, ctx), d).toThrow(CliError);
  });
});
