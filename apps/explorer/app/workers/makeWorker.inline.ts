import LayoutWorker from './layout.worker.ts?worker&inline';

/**
 * Layout worker factory for `verdant build` static sites (VERDANT_SINGLE_BUNDLE=1). Vite bundles the worker (ELK
 * included) as one classic script embedded in the app and starts it from a Blob URL: a worker loaded by URL cannot start
 * on a page opened from disk (file:// origins may not load module or same-directory worker scripts in Chromium), and
 * the Blob needs no fetch.
 */
export function makeLayoutWorker(): Worker {
  return new LayoutWorker({ name: 'verdant-layout' });
}
