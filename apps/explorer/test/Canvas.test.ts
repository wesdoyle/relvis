// @vitest-environment happy-dom
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import Canvas from '../app/components/Canvas.vue';

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  HTMLElement.prototype.setPointerCapture = () => {};
  HTMLElement.prototype.releasePointerCapture = () => {};
  HTMLElement.prototype.hasPointerCapture = () => true;
});

let app: App | null = null;
afterEach(() => { app?.unmount(); app = null; document.body.innerHTML = ''; });

function mount() {
  const events = { backgroundClick: 0, fitRequest: 0, tableClick: 0 };
  const host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp({
    render: () => h(Canvas, { onBackgroundClick: () => { events.backgroundClick++; }, onFitRequest: () => { events.fitRequest++; } },
      { default: () => h('g', { 'data-table': 't', onClick: () => { events.tableClick++; } }, [h('rect')]) }),
  });
  app.mount(host);
  const transform = () => host.querySelector('svg > g')!.getAttribute('transform');
  return { events, transform, root: host.querySelector('.canvas') as HTMLElement, table: host.querySelector('[data-table]') as Element };
}
const ptr = (type: string, x = 0, y = 0) => new PointerEvent(type, { bubbles: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId: 1, clientX: x, clientY: y });

describe('Canvas', () => {
  it('pointerdown+up on a table emits no backgroundClick', () => {
    const { events, table } = mount();
    table.dispatchEvent(ptr('pointerdown')); table.dispatchEvent(ptr('pointerup'));
    expect(events.backgroundClick).toBe(0);
  });
  it('click on the background emits exactly one backgroundClick', () => {
    const { events, root } = mount();
    root.dispatchEvent(ptr('pointerdown')); root.dispatchEvent(ptr('pointerup'));
    expect(events.backgroundClick).toBe(1);
  });
  it('a 10px background drag emits no backgroundClick', () => {
    const { events, root } = mount();
    root.dispatchEvent(ptr('pointerdown')); root.dispatchEvent(ptr('pointermove', 10, 0)); root.dispatchEvent(ptr('pointerup', 10, 0));
    expect(events.backgroundClick).toBe(0);
  });
  it('dblclick on the background emits fitRequest only', () => {
    const { events, root } = mount();
    root.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(events.fitRequest).toBe(1); expect(events.backgroundClick).toBe(0);
  });
  it('pointercancel clears the drag so a later pointerup is not a click', () => {
    const { events, root } = mount();
    root.dispatchEvent(ptr('pointerdown')); root.dispatchEvent(new Event('pointercancel', { bubbles: true })); root.dispatchEvent(ptr('pointerup'));
    expect(events.backgroundClick).toBe(0);
  });
  it('a drag that starts on a table pans the canvas and suppresses the click that follows', async () => {
    const { events, table, transform, root } = mount();
    const before = transform();
    table.dispatchEvent(ptr('pointerdown', 0, 0)); table.dispatchEvent(ptr('pointermove', 40, 25)); table.dispatchEvent(ptr('pointerup', 40, 25));
    table.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(transform()).not.toBe(before);
    expect(transform()).toContain('translate(40 25)');
    expect(events.tableClick).toBe(0); expect(events.backgroundClick).toBe(0);
    // only the one click after the drag is swallowed
    root.dispatchEvent(ptr('pointerdown', 40, 25)); table.dispatchEvent(ptr('pointerup', 40, 25));
    table.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(events.tableClick).toBe(1);
  });
  it('a press on a table without movement does not pan; the click reaches the table and no backgroundClick fires', async () => {
    const { events, table, transform } = mount();
    const before = transform();
    table.dispatchEvent(ptr('pointerdown', 5, 5)); table.dispatchEvent(ptr('pointermove', 6, 6)); table.dispatchEvent(ptr('pointerup', 6, 6));
    table.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(transform()).toBe(before);
    expect(events.tableClick).toBe(1); expect(events.backgroundClick).toBe(0);
  });
  it('pointer capture is taken only once the press has moved past 3px', () => {
    const { root, table } = mount();
    let captured = 0; const orig = HTMLElement.prototype.setPointerCapture;
    HTMLElement.prototype.setPointerCapture = () => { captured++; };
    try {
      table.dispatchEvent(ptr('pointerdown', 0, 0)); expect(captured).toBe(0);
      table.dispatchEvent(ptr('pointermove', 2, 0)); expect(captured).toBe(0);
      table.dispatchEvent(ptr('pointermove', 10, 0)); expect(captured).toBe(1);
      table.dispatchEvent(ptr('pointermove', 20, 0)); expect(captured).toBe(1);
      root.dispatchEvent(ptr('pointerup', 20, 0));
    } finally { HTMLElement.prototype.setPointerCapture = orig; }
  });
  it('a move with no button held clears a pending drag, so hovering back does not pan', async () => {
    const { root, transform } = mount();
    const before = transform();
    root.dispatchEvent(ptr('pointerdown', 0, 0));
    root.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, buttons: 0, clientX: 50, clientY: 40 }));
    root.dispatchEvent(ptr('pointermove', 80, 60));
    await nextTick();
    expect(transform()).toBe(before);
  });
  it('centerOn puts a world point at the middle of the viewport at the current scale, and visibleRect follows', async () => {
    const orig = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, toJSON() {} }) as DOMRect;
    try {
      const { mount: vtuMount } = await import('@vue/test-utils');
      const w = vtuMount(Canvas, { attachTo: document.body });
      const vm = w.vm as unknown as { centerOn: (x: number, y: number, animate?: boolean) => void; visibleRect: { x: number; y: number; width: number; height: number } };
      vm.centerOn(1000, 2000, false); await nextTick();
      expect(w.find('svg > g').attributes('transform')).toBe('translate(-600 -1700) scale(1)');
      expect(vm.visibleRect).toEqual({ x: 600, y: 1700, width: 800, height: 600 });
      // Animated, the promise resolves once the pan has arrived.
      await (vm.centerOn as (x: number, y: number) => Promise<void>)(0, 0);
      expect(w.find('svg > g').attributes('transform')).toBe('translate(400 300) scale(1)');
      // A superseded animation resolves too (no caller is left waiting).
      const first = (vm.centerOn as (x: number, y: number) => Promise<void>)(100, 100);
      vm.centerOn(0, 0, false);
      await first;
      w.unmount();
    } finally { HTMLElement.prototype.getBoundingClientRect = orig; }
  });
});
