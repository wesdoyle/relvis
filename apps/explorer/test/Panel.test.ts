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
  describe('tabs', () => {
    const tabs = [{ id: 'inspector', label: 'Inspector' }, { id: 'findings', label: 'Findings', count: 3 }];
    it('renders a tablist of tab buttons with aria-selected, and the active tab\'s panel', async () => {
      const w = mount(Panel, { props: { side: 'right', open: true, title: 'Details', tabs, activeTab: 'inspector' }, slots: { default: '<p>x</p>' } });
      const list = w.find('[role="tablist"]');
      expect(list.exists()).toBe(true);
      const t = w.findAll('[role="tab"]');
      expect(t.map((b) => b.element.tagName)).toEqual(['BUTTON', 'BUTTON']);
      expect(t.map((b) => b.attributes('aria-selected'))).toEqual(['true', 'false']);
      expect(t.map((b) => b.attributes('tabindex'))).toEqual(['0', '-1']);
      expect(t[1]!.text()).toContain('Findings'); expect(t[1]!.find('[data-count]').text()).toBe('3');
      const panel = w.find('[role="tabpanel"]');
      expect(panel.attributes('aria-labelledby')).toBe(t[0]!.attributes('id'));
      expect(t[0]!.attributes('aria-controls')).toBe(panel.attributes('id'));
      expect(w.find('h2').exists()).toBe(false); // the tabs replace the title
      expect(w.find('.toggle').attributes('aria-label')).toBe('Toggle Details');
    });
    it('click and ArrowLeft/ArrowRight emit update:activeTab and move focus', async () => {
      const w = mount(Panel, { props: { side: 'right', open: true, title: 'Details', tabs, activeTab: 'inspector' }, slots: { default: '<p>x</p>' }, attachTo: document.body });
      try {
        await w.findAll('[role="tab"]')[1]!.trigger('click');
        expect(w.emitted('update:activeTab')).toEqual([['findings']]);
        await w.findAll('[role="tab"]')[0]!.trigger('keydown', { key: 'ArrowRight' });
        expect(w.emitted('update:activeTab')![1]).toEqual(['findings']);
        await w.setProps({ activeTab: 'findings' });
        expect(document.activeElement).toBe(w.findAll('[role="tab"]')[1]!.element);
        await w.findAll('[role="tab"]')[1]!.trigger('keydown', { key: 'ArrowLeft' });
        expect(w.emitted('update:activeTab')![2]).toEqual(['inspector']);
        // Wraps around.
        await w.findAll('[role="tab"]')[1]!.trigger('keydown', { key: 'ArrowRight' });
        expect(w.emitted('update:activeTab')![3]).toEqual(['inspector']);
      } finally { w.unmount(); }
    });
    it('closed, the tabs are not rendered and the toggle has no aria-controls', async () => {
      const w = mount(Panel, { props: { side: 'right', open: false, title: 'Details', tabs, activeTab: 'inspector' }, slots: { default: '<p>x</p>' } });
      expect(w.find('[role="tablist"]').exists()).toBe(false);
      expect(w.find('.toggle').attributes('aria-controls')).toBeUndefined();
    });
    it('without tabs: a title heading, no tablist', () => {
      const w = mount(Panel, { props: { side: 'left', open: true, title: 'Tables' }, slots: { default: '<p>x</p>' } });
      expect(w.find('h2').text()).toBe('Tables');
      expect(w.find('[role="tablist"]').exists()).toBe(false);
      expect(w.find('[role="tabpanel"]').exists()).toBe(false);
    });
  });
});
