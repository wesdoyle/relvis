import type { ELK as ElkInstance } from 'elkjs/lib/elk-api';
import type { ElkNode } from '../utils/layoutTypes';

// The elkjs 0.12.0 bundled build detects a worker context via typeof document. elk.bundled.js embeds the ELK engine, which checks `typeof document === 'undefined'` to decide
// whether it is itself running as the worker. If so it takes over self.onmessage and exports no
// FakeWorker, so `new ELK()` throws "_Worker is not a constructor". Define a stub `document`
// while the bundle evaluates so it takes its in-process (FakeWorker) path, then remove it.
async function loadElk(): Promise<ElkInstance> {
  const g = globalThis as { document?: unknown };
  g.document = {};
  try {
    const { default: ELK } = await import('elkjs/lib/elk.bundled.js');
    return new ELK();
  } finally {
    delete g.document;
  }
}
const elkReady = loadElk();

self.onmessage = async (e: MessageEvent<{ id: number; graph: ElkNode }>) => {
  const { id, graph } = e.data; const t0 = performance.now();
  try { const elk = await elkReady; const out = await elk.layout(graph); self.postMessage({ id, graph: out, ms: performance.now() - t0 }); }
  catch (err) { self.postMessage({ id, error: (err as Error).message }); }
};
