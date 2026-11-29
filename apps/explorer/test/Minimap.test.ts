// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import Minimap from '../app/components/Minimap.vue';

let w: VueWrapper | null = null;
afterEach(() => { w?.unmount(); w = null; });
const bounds = { x: 0, y: 0, width: 1600, height: 1000 };
const nodes = [{ x: 0, y: 0, width: 400, height: 200 }, { x: 1200, y: 800, width: 400, height: 200 }];

describe('Minimap', () => {
  it('draws the nodes and the viewport scaled into 160×100 with a 4px inset, centered', () => {
    w = mount(Minimap, { props: { bounds, nodes, viewport: { x: 800, y: 500, width: 400, height: 250 } } });
    const rects = w.findAll('rect.node');
    expect(rects).toHaveLength(2);
    // k = min(152/1600, 92/1000) = 0.092; x offset (160 - 1600k)/2 = 6.4, y offset 4
    expect(rects[1]!.attributes('x')).toBe('116.8'); expect(rects[1]!.attributes('width')).toBe('36.8');
    const v = w.find('rect.view');
    expect([v.attributes('x'), v.attributes('y'), v.attributes('width'), v.attributes('height')]).toEqual(['80', '50', '36.8', '23']);
  });
  it('a click emits the world point under it', async () => {
    w = mount(Minimap, { props: { bounds, nodes, viewport: { x: 0, y: 0, width: 400, height: 250 } } });
    const svg = w.find('svg').element as SVGSVGElement;
    svg.getBoundingClientRect = () => ({ left: 10, top: 20, x: 10, y: 20, width: 160, height: 100, right: 170, bottom: 120, toJSON() {} }) as DOMRect;
    svg.dispatchEvent(new MouseEvent('click', { clientX: 90, clientY: 70, bubbles: true }));
    const [[x, y]] = w.emitted('jump') as [[number, number]];
    expect(x).toBeCloseTo(800); expect(y).toBeCloseTo(500);
    // The bounding rect includes the 1px border; the drawing starts inside it.
    Object.defineProperty(svg, 'clientLeft', { value: 1, configurable: true }); Object.defineProperty(svg, 'clientTop', { value: 1, configurable: true });
    svg.dispatchEvent(new MouseEvent('click', { clientX: 91, clientY: 71, bubbles: true }));
    const [, [x2, y2]] = w.emitted('jump') as [[number, number], [number, number]];
    expect(x2).toBeCloseTo(800); expect(y2).toBeCloseTo(500);
  });
  it('centers a scene whose shape does not match the minimap', () => {
    w = mount(Minimap, { props: { bounds: { x: 0, y: 0, width: 1000, height: 1000 }, nodes: [{ x: 0, y: 0, width: 1000, height: 1000 }], viewport: { x: 0, y: 0, width: 10, height: 10 } } });
    const r = w.find('rect.node');
    expect(r.attributes('x')).toBe('34'); expect(r.attributes('width')).toBe('92');
  });
  it('a click in the margin beyond the scene jumps to the nearest point inside it', () => {
    w = mount(Minimap, { props: { bounds: { x: 0, y: 0, width: 1000, height: 1000 }, nodes: [], viewport: { x: 0, y: 0, width: 10, height: 10 } } });
    const svg = w.find('svg').element as SVGSVGElement;
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, x: 0, y: 0, width: 160, height: 100, right: 160, bottom: 100, toJSON() {} }) as DOMRect;
    svg.dispatchEvent(new MouseEvent('click', { clientX: 2, clientY: 99, bubbles: true }));
    expect(w.emitted('jump')).toEqual([[0, 1000]]);
  });
});
