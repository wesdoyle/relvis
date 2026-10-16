export default defineNuxtConfig({
  ssr: false,
  compatibilityDate: '2026-01-01',
  app: { baseURL: './', buildAssetsDir: 'assets/', head: { title: 'flowerd', script: [{ innerHTML: "try{var t=localStorage.getItem('flowerd:theme');if(t==='light'||t==='dark')document.documentElement.setAttribute('data-theme',t)}catch(e){}", tagPosition: 'head' }], meta: [{ name: 'viewport', content: 'width=device-width, initial-scale=1' }] } },
  css: ['@fontsource-variable/inter', '@fontsource-variable/jetbrains-mono', '~/assets/css/main.css'],
  runtimeConfig: { databaseUrl: '', cacheTtlSeconds: 300, public: { mode: 'static' } },
  nitro: { prerender: { routes: ['/'] } },
  vite: { worker: { format: 'es' }, optimizeDeps: { include: ['elkjs/lib/elk.bundled.js'] } },
  typescript: { strict: true, typeCheck: false },
});
