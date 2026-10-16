// @vitest-environment happy-dom
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { createApp, h, type App } from 'vue';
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
  const events = { backgroundClick: 0, fitRequest: 0 };
  const host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp({
    render: () => h(Canvas, { onBackgroundClick: () => { events.backgroundClick++; }, onFitRequest: () => { events.fitRequest++; } },
      { default: () => h('g', { 'data-table': 't' }, [h('rect')]) }),
  });
  app.mount(host);
  return { events, root: host.querySelector('.canvas') as HTMLElement, table: host.querySelector('[data-table]') as Element };
}
const ptr = (type: string, x = 0, y = 0) => new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: x, clientY: y });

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
});
