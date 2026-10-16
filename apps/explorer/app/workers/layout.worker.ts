import type { ELK as ElkInstance } from 'elkjs/lib/elk-api';
import type { ElkNode } from '../utils/layoutTypes';

// elkjs 0.12.0's bundled build decides whether it is itself the worker by checking `typeof document === 'undefined'`.
// Inside our module worker that check is true, so it would take over self.onmessage and export no FakeWorker, and
// `new ELK()` would throw "_Worker is not a constructor". A stub `document` while the bundle evaluates sends it down
// the in-process (FakeWorker) path; the stub is removed straight after.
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
