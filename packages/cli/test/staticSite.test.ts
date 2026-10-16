import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { runInNewContext } from 'node:vm';
import { checkOutputDir, relocateIndexHtml, schemaScript } from '../src/staticSite.ts';
import { CliError } from '../src/io.ts';

// The shape `nuxt generate` writes for this app with FLOWERD_SINGLE_BUNDLE=1 (one script, one stylesheet).
const generated = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>flowerd</title>'
  + '<script type="importmap">{"imports":{"#entry":"/assets/App1.js"}}</script>'
  + '<script>try{var t=localStorage.getItem(\'flowerd:theme\')}catch(e){}</script>'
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
  it('keeps the theme script and app mount point', () => { expect(out).toContain('flowerd:theme'); expect(out).toContain('<div id="__nuxt"></div>'); });
  it('refuses output it does not recognise', () => {
    expect(() => relocateIndexHtml(generated.replace(/<script type="module"[^>]*><\/script>/, ''))).toThrow(/entry script/);
    expect(() => relocateIndexHtml(generated + '<img src="/assets/x.png">')).toThrow(/absolute/);
    expect(() => relocateIndexHtml(generated.replace('baseURL:"/"', 'baseURL:"/x/"'))).toThrow(/app config/);
  });
});

describe('schemaScript', () => {
  it('sets window.__FLOWERD_SCHEMA__ and escapes </script> and <!--', () => {
    const doc = { version: 1, note: '</script><!-- x -->', u: ' ' };
    const js = schemaScript(doc);
    expect(js).not.toMatch(/<\/script|<!--/i);
    const window: Record<string, unknown> = {};
    runInNewContext(js, { window });
    expect(window['__FLOWERD_SCHEMA__']).toEqual(doc);
  });
});

describe('checkOutputDir', () => {
  const ctx = { cwd: '/work/project', explorer: '/opt/flowerd/apps/explorer' };
  const base = mkdtempSync(join(tmpdir(), 'flowerd-out-'));
  it('accepts a missing, empty or previous-build directory', () => {
    expect(() => checkOutputDir(join(base, 'missing'), ctx)).not.toThrow();
    mkdirSync(join(base, 'empty')); expect(() => checkOutputDir(join(base, 'empty'), ctx)).not.toThrow();
    mkdirSync(join(base, 'prev')); writeFileSync(join(base, 'prev', 'index.html'), ''); writeFileSync(join(base, 'prev', 'schema.json'), '');
    expect(() => checkOutputDir(join(base, 'prev'), ctx)).not.toThrow();
  });
  it('refuses to empty a directory that is not a flowerd build', () => {
    mkdirSync(join(base, 'docs')); writeFileSync(join(base, 'docs', 'notes.md'), 'x');
    expect(() => checkOutputDir(join(base, 'docs'), ctx)).toThrow(CliError);
  });
  it('refuses the working directory, its ancestors, the home and root directories, and the explorer', () => {
    for (const d of ['/work/project', '/work', parse(process.cwd()).root, homedir(), '/opt/flowerd/apps/explorer', '/opt/flowerd/apps/explorer/public', '/opt/flowerd'])
      expect(() => checkOutputDir(d, ctx), d).toThrow(CliError);
  });
});
