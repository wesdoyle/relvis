/** Layout worker factory for served builds (`nuxt dev`, `nuxt build`): Vite bundles the module worker as its own file. */
export function makeLayoutWorker(): Worker {
  return new Worker(new URL('./layout.worker.ts', import.meta.url), { type: 'module', name: 'flowerd-layout' });
}
