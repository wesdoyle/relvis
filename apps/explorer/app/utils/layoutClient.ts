import type { ElkNode, LayoutRequest, LayoutResult } from './layoutTypes';

export function gridLayout(graph: ElkNode): ElkNode {
  const children = graph.children ?? [];
  const cols = Math.max(1, Math.ceil(Math.sqrt(children.length)));
  const colW = Math.max(...children.map((c) => c.width ?? 100), 100) + 60;
  const rowH = Math.max(...children.map((c) => c.height ?? 40), 40) + 60;
  return { ...graph, children: children.map((c, i) => ({ ...c, x: (i % cols) * colW, y: Math.floor(i / cols) * rowH })), edges: (graph.edges ?? []).map((e) => ({ ...e, sections: undefined })) };
}

export function createLayoutClient(makeWorker: () => Worker, fallback: (g: ElkNode) => ElkNode, timeoutMs = 20_000) {
  let worker: Worker | null = null; let broken = false;
  const pending = new Map<string, { req: LayoutRequest; resolve: (r: LayoutResult) => void; timer: ReturnType<typeof setTimeout> }>();
  function failAll(reason: string) {
    broken = true; worker?.terminate(); worker = null;
    for (const [id, p] of pending) { clearTimeout(p.timer); p.resolve({ id, graph: fallback(p.req.graph), ms: 0, fallback: true }); console.warn(`layout worker unavailable (${reason}); using grid fallback`); }
    pending.clear();
  }
  function ensure(): Worker | null {
    if (broken) return null;
    if (!worker) {
      try { worker = makeWorker(); } catch (e) { failAll((e as Error).message); return null; }
      worker.onmessage = (e: MessageEvent<{ id: string; graph?: ElkNode; ms?: number; error?: string }>) => {
        const p = pending.get(e.data.id); if (!p) return; pending.delete(e.data.id); clearTimeout(p.timer);
        if (e.data.error || !e.data.graph) p.resolve({ id: e.data.id, graph: fallback(p.req.graph), ms: 0, fallback: true });
        else p.resolve({ id: e.data.id, graph: e.data.graph, ms: e.data.ms ?? 0, fallback: false });
      };
      worker.onerror = () => failAll('worker error');
    }
    return worker;
  }
  return {
    layout(req: LayoutRequest): Promise<LayoutResult> {
      return new Promise((resolve) => {
        const w = ensure();
        if (!w) return resolve({ id: req.id, graph: fallback(req.graph), ms: 0, fallback: true });
        const timer = setTimeout(() => { pending.delete(req.id); resolve({ id: req.id, graph: fallback(req.graph), ms: 0, fallback: true }); }, timeoutMs);
        pending.set(req.id, { req, resolve, timer });
        w.postMessage(req);
      });
    },
    dispose() { worker?.terminate(); worker = null; pending.clear(); },
  };
}

/** Production factory: Vite bundles the module worker. */
export function makeLayoutWorker(): Worker {
  return new Worker(new URL('../workers/layout.worker.ts', import.meta.url), { type: 'module' });
}
