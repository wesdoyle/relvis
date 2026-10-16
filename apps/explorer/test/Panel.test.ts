// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import Panel from '../app/components/Panel.vue';

describe('Panel', () => {
  it('toggle has a stable label, aria-expanded and aria-controls pointing at the content', async () => {
    const w = mount(Panel, { props: { side: 'left', open: true, title: 'Tables' }, slots: { default: '<p>x</p>' } });
    const btn = w.find('.toggle');
    expect(btn.attributes('aria-label')).toBe('Toggle Tables');
    expect(btn.attributes('aria-expanded')).toBe('true');
    expect(w.find(`#${CSS.escape(btn.attributes('aria-controls')!)}`).exists()).toBe(true);
    await w.setProps({ open: false });
    expect(btn.attributes('aria-label')).toBe('Toggle Tables'); expect(btn.attributes('aria-expanded')).toBe('false');
    // Closed, the content is not rendered, so the toggle must not point at a missing element.
    expect(btn.attributes('aria-controls')).toBeUndefined();
  });
  it('arrow keys inside a panel do not reach the window (canvas) bindings', async () => {
    const w = mount(Panel, { props: { side: 'right', open: true, title: 'Inspector' }, slots: { default: '<button class="inner">x</button>' }, attachTo: document.body });
    const seen: string[] = []; const spy = (e: KeyboardEvent) => seen.push(e.key);
    window.addEventListener('keydown', spy);
    try {
      await w.find('.inner').trigger('keydown', { key: 'ArrowDown' });
      await w.find('.inner').trigger('keydown', { key: 'Escape' });
      expect(seen).toEqual(['Escape']);
    } finally { window.removeEventListener('keydown', spy); w.unmount(); }
  });
});
