import { describe, it, expect, vi } from 'vitest';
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

describe('layoutClient lifecycle', () => {
  class ManualWorker {
    onmessage: ((e: MessageEvent) => void) | null = null; onerror: ((e: Event) => void) | null = null;
    posted: { id: number; graph: unknown }[] = []; terminated = false;
    postMessage(m: { id: number; graph: unknown }) { this.posted.push(m); }
    reply(id: number, x: number) { this.onmessage?.({ data: { id, graph: { id: 'root', children: [{ id: 'a', x }] }, ms: 1 } } as MessageEvent); }
    terminate() { this.terminated = true; }
  }
  const setup = (timeoutMs = 1000) => { const w = new ManualWorker(); return { w, c: createLayoutClient(() => w as unknown as Worker, gridLayout, timeoutMs) }; };

  it('resolves concurrent requests with the same caller id independently', async () => {
    const { w, c } = setup();
    const p1 = c.layout({ id: 'same', graph }); const p2 = c.layout({ id: 'same', graph });
    const [m1, m2] = w.posted as [{ id: number }, { id: number }];
    expect(m1.id).not.toBe(m2.id);
    w.reply(m2.id, 22); w.reply(m1.id, 11);
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.id).toBe('same'); expect(r2.id).toBe('same');
    expect(r1.graph.children?.[0]?.x).toBe(11); expect(r2.graph.children?.[0]?.x).toBe(22);
    expect(r1.fallback || r2.fallback).toBe(false);
  });

  it('times out to fallback and ignores a late reply without affecting a newer request', async () => {
    vi.useFakeTimers();
    try {
      const { w, c } = setup(1000);
      const p1 = c.layout({ id: 'x', graph });
      vi.advanceTimersByTime(1001);
      expect((await p1).fallback).toBe(true);
      const p2 = c.layout({ id: 'x', graph });
      w.reply(w.posted[0]!.id, 99); // late reply for the timed-out request
      w.reply(w.posted[1]!.id, 5);
      const r2 = await p2;
      expect(r2.fallback).toBe(false); expect(r2.graph.children?.[0]?.x).toBe(5);
    } finally { vi.useRealTimers(); }
  });

  it('dispose resolves pending requests with fallback, clears timers and terminates', async () => {
    vi.useFakeTimers();
    try {
      const { w, c } = setup();
      const p1 = c.layout({ id: 'a', graph }); const p2 = c.layout({ id: 'b', graph });
      c.dispose();
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.fallback).toBe(true); expect(r2.fallback).toBe(true); expect(r1.id).toBe('a'); expect(r2.id).toBe('b');
      expect(w.terminated).toBe(true); expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it('falls back for later requests after a crash following a successful reply', async () => {
    const { w, c } = setup();
    const p1 = c.layout({ id: 'a', graph }); w.reply(w.posted[0]!.id, 1);
    expect((await p1).fallback).toBe(false);
    w.onerror?.(new Event('error'));
    expect((await c.layout({ id: 'b', graph })).fallback).toBe(true);
  });

  it('warns once per failure event, including when makeWorker throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { w, c } = setup();
      void c.layout({ id: 'a', graph }); void c.layout({ id: 'b', graph });
      w.onerror?.(new Event('error'));
      expect(warn).toHaveBeenCalledTimes(1);
      warn.mockClear();
      const c2 = createLayoutClient(() => { throw new Error('nope'); }, gridLayout);
      expect((await c2.layout({ id: 'z', graph })).fallback).toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally { warn.mockRestore(); }
  });

  it('gridLayout with zero children returns an empty array without NaN', () => {
    const g = gridLayout({ id: 'r', children: [], edges: [] });
    expect(g.children).toEqual([]);
    expect(JSON.stringify(g)).not.toMatch(/NaN|Infinity/);
  });
});
