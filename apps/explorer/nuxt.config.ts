import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The explorer version, compiled into the app: the map scene cache key includes it, so a new version re-lays out.
const version = (JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }).version;

// Set by `verdant build`: emit the client as a single script and a single stylesheet, so the CLI can turn it into a
// classic script that loads from file:// (no module chunks, no runtime preloading of CSS or JS dependencies).
const singleBundle = process.env.VERDANT_SINGLE_BUNDLE === '1';
const layoutWorker = fileURLToPath(new URL(singleBundle ? './app/workers/makeWorker.inline.ts' : './app/workers/makeWorker.url.ts', import.meta.url));

export default defineNuxtConfig({
  ssr: false,
  compatibilityDate: '2026-01-01',
  app: { baseURL: './', buildAssetsDir: 'assets/', head: { title: 'verdant', script: [{ innerHTML: "try{var t=localStorage.getItem('verdant:theme');if(t==='light'||t==='dark')document.documentElement.setAttribute('data-theme',t)}catch(e){}", tagPosition: 'head' }], meta: [{ name: 'viewport', content: 'width=device-width, initial-scale=1' }] } },
  css: ['@fontsource-variable/inter', '@fontsource-variable/jetbrains-mono', '~/assets/css/main.css'],
  runtimeConfig: { databaseUrl: '', databaseConnection: '', cacheTtlSeconds: 300, public: { mode: 'static' } },
  nitro: { prerender: { routes: ['/'] } },
  alias: { '#layout-worker': layoutWorker },
  experimental: { appManifest: false },
  vite: {
    define: { __VERDANT_VERSION__: JSON.stringify(version) },
    // Static builds embed the worker as one classic (IIFE) script, started from a Blob URL; served builds load the
    // module worker by URL, so the app chunk does not carry ELK.
    worker: { format: singleBundle ? 'iife' : 'es' },
    optimizeDeps: { include: ['elkjs/lib/elk.bundled.js'] },
    build: {
      // The single static-site bundle carries the embedded ELK worker (about 1.5 MB), past Vite's 500 kB warning.
      ...(singleBundle ? { chunkSizeWarningLimit: 4096 } : {}),
      // One IIFE script with no import.meta (the only uses are Vite's preload helper, which has nothing to preload).
      ...(singleBundle ? { cssCodeSplit: false, modulePreload: false, rolldownOptions: { output: { codeSplitting: false, format: 'iife' as const }, transform: { define: { 'import.meta.url': 'undefined', 'import.meta.resolve': 'undefined' } } } } : {}),
    },
  },
  typescript: { strict: true, typeCheck: false },
});
