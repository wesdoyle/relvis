import { createLayoutClient, gridLayout } from '../utils/layoutClient';
// Resolved by nuxt.config: the URL module worker, or the embedded Blob worker in `flowerd build` output.
import { makeLayoutWorker } from '#layout-worker';

let client: ReturnType<typeof createLayoutClient> | null = null;

/** Browser-only singleton; the client holds a Worker, so it is kept out of useState. */
export function useLayoutClient() {
  if (!import.meta.client) throw new Error('useLayoutClient is browser-only');
  client ??= createLayoutClient(makeLayoutWorker, gridLayout);
  return client;
}
