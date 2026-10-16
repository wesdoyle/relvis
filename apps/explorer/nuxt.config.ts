// Set by `flowerd build`: emit the client as a single script and a single stylesheet, so the CLI can turn it into a
// classic script that loads from file:// (no module chunks, no runtime preloading of CSS or JS dependencies).
const singleBundle = process.env.FLOWERD_SINGLE_BUNDLE === '1';

export default defineNuxtConfig({
  ssr: false,
  compatibilityDate: '2026-01-01',
  app: { baseURL: './', buildAssetsDir: 'assets/', head: { title: 'flowerd', script: [{ innerHTML: "try{var t=localStorage.getItem('flowerd:theme');if(t==='light'||t==='dark')document.documentElement.setAttribute('data-theme',t)}catch(e){}", tagPosition: 'head' }], meta: [{ name: 'viewport', content: 'width=device-width, initial-scale=1' }] } },
  css: ['@fontsource-variable/inter', '@fontsource-variable/jetbrains-mono', '~/assets/css/main.css'],
  runtimeConfig: { databaseUrl: '', cacheTtlSeconds: 300, public: { mode: 'static' } },
  nitro: { prerender: { routes: ['/'] } },
  experimental: { appManifest: false },
  vite: {
    // A classic (IIFE) worker with ELK inlined; layoutClient embeds it and starts it from a Blob URL.
    worker: { format: 'iife' },
    optimizeDeps: { include: ['elkjs/lib/elk.bundled.js'] },
    // The app chunk carries the embedded ELK worker (about 1.5 MB), well past Vite's default 500 kB warning.
    build: {
      chunkSizeWarningLimit: 4096,
      // One IIFE script with no import.meta (the only uses are Vite's preload helper, which has nothing to preload).
      ...(singleBundle ? { cssCodeSplit: false, modulePreload: false, rolldownOptions: { output: { codeSplitting: false, format: 'iife' as const }, transform: { define: { 'import.meta.url': 'undefined', 'import.meta.resolve': 'undefined' } } } } : {}),
    },
  },
  typescript: { strict: true, typeCheck: false },
});
