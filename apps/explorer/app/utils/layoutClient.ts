import type { ElkNode, LayoutRequest, LayoutResult } from './layoutTypes';
import LayoutWorker from '../workers/layout.worker.ts?worker&inline';

export function gridLayout(graph: ElkNode): ElkNode {
  const children = graph.children ?? [];
  const cols = Math.max(1, Math.ceil(Math.sqrt(children.length)));
  const colW = Math.max(...children.map((c) => c.width ?? 100), 100) + 60;
  const rowH = Math.max(...children.map((c) => c.height ?? 40), 40) + 60;
  return { ...graph, children: children.map((c, i) => ({ ...c, x: (i % cols) * colW, y: Math.floor(i / cols) * rowH })), edges: (graph.edges ?? []).map((e) => ({ ...e, sections: undefined })) };
}

export function createLayoutClient(makeWorker: () => Worker, fallback: (g: ElkNode) => ElkNode, timeoutMs = 20_000) {
  let worker: Worker | null = null; let broken = false; let seq = 0;
  // Keyed by an internal sequence number so concurrent requests with the same caller id stay independent.
  const pending = new Map<number, { req: LayoutRequest; resolve: (r: LayoutResult) => void; timer: ReturnType<typeof setTimeout> }>();
  const fallbackResult = (req: LayoutRequest): LayoutResult => ({ id: req.id, graph: fallback(req.graph), ms: 0, fallback: true });
  function resolveAllWithFallback() {
    for (const p of pending.values()) { clearTimeout(p.timer); p.resolve(fallbackResult(p.req)); }
    pending.clear();
  }
  function failAll(reason: string) {
    broken = true; worker?.terminate(); worker = null;
    console.warn(`layout worker unavailable (${reason}); using grid fallback`);
    resolveAllWithFallback();
  }
  function ensure(): Worker | null {
    if (broken) return null;
    if (!worker) {
      try { worker = makeWorker(); } catch (e) { failAll((e as Error).message); return null; }
      worker.onmessage = (e: MessageEvent<{ id: number; graph?: ElkNode; ms?: number; error?: string }>) => {
        const p = pending.get(e.data.id); if (!p) return; pending.delete(e.data.id); clearTimeout(p.timer);
        if (e.data.error || !e.data.graph) p.resolve(fallbackResult(p.req));
        else p.resolve({ id: p.req.id, graph: e.data.graph, ms: e.data.ms ?? 0, fallback: false });
      };
      worker.onerror = () => failAll('worker error');
    }
    return worker;
  }
  return {
    layout(req: LayoutRequest): Promise<LayoutResult> {
      return new Promise((resolve) => {
        const w = ensure();
        if (!w) return resolve(fallbackResult(req));
        const key = ++seq;
        const timer = setTimeout(() => { if (pending.delete(key)) resolve(fallbackResult(req)); }, timeoutMs);
        pending.set(key, { req, resolve, timer });
        w.postMessage({ id: key, graph: req.graph });
      });
    },
    dispose() { resolveAllWithFallback(); worker?.terminate(); worker = null; },
  };
}

/**
 * Production factory. Vite bundles the worker (ELK included) as one classic script embedded in the app and starts it
 * from a Blob URL: a worker loaded by URL cannot start on a static site opened from disk (file:// origins may not load
 * module or same-directory worker scripts in Chromium), and the Blob needs no fetch.
 */
export function makeLayoutWorker(): Worker {
  return new LayoutWorker({ name: 'flowerd-layout' });
}
