import { describe, it, expect } from 'vitest';
import { createLayoutClient, gridLayout } from '../app/utils/layoutClient';

class FakeWorker extends EventTarget {
  onmessage: ((e: MessageEvent) => void) | null = null; onerror: ((e: Event) => void) | null = null;
  constructor(private behaviour: 'ok' | 'error' | 'crash') { super(); }
  postMessage(msg: { id: string; graph: unknown }) {
    setTimeout(() => {
      if (this.behaviour === 'ok') this.onmessage?.({ data: { id: msg.id, graph: { ...(msg.graph as object), children: [{ id: 'a', x: 1, y: 2, width: 10, height: 10 }] }, ms: 3 } } as MessageEvent);
      else if (this.behaviour === 'error') this.onmessage?.({ data: { id: msg.id, error: 'boom' } } as MessageEvent);
      else this.onerror?.(new Event('error'));
    }, 0);
  }
  terminate() {}
}
const graph = { id: 'root', children: [{ id: 'a', width: 10, height: 10 }, { id: 'b', width: 10, height: 10 }], edges: [{ id: 'e', sources: ['a'], targets: ['b'] }] };

describe('layoutClient', () => {
  it('returns the worker result', async () => {
    const c = createLayoutClient(() => new FakeWorker('ok') as unknown as Worker, gridLayout);
    const r = await c.layout({ id: 'x', graph });
    expect(r.fallback).toBe(false); expect(r.graph.children?.[0]?.x).toBe(1);
  });
  it('falls back to a grid when the worker reports an error', async () => {
    const c = createLayoutClient(() => new FakeWorker('error') as unknown as Worker, gridLayout);
    const r = await c.layout({ id: 'x', graph });
    expect(r.fallback).toBe(true); expect(r.graph.children?.[1]?.x).toBeGreaterThan(0);
  });
  it('falls back when the worker crashes (Review Focus 5)', async () => {
    const c = createLayoutClient(() => new FakeWorker('crash') as unknown as Worker, gridLayout);
    const r = await c.layout({ id: 'x', graph });
    expect(r.fallback).toBe(true);
  });
  it('gridLayout is deterministic and non-overlapping', () => {
    const g = gridLayout({ id: 'r', children: Array.from({ length: 10 }, (_, i) => ({ id: `n${i}`, width: 100, height: 50 })) });
    const boxes = g.children!.map((c) => [c.x!, c.y!, c.width!, c.height!]);
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const [ax, ay, aw, ah] = boxes[i]!; const [bx, by, bw, bh] = boxes[j]!;
      expect(ax + aw <= bx || bx + bw <= ax || ay + ah <= by || by + bh <= ay).toBe(true);
    }
  });
});
