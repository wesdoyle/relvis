// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import StatusStrip from '../app/components/StatusStrip.vue';

describe('StatusStrip', () => {
  it('pluralises counts and is a polite live region', () => {
    const one = mount(StatusStrip, { props: { shown: 1, hidden: 0, edges: 1, chips: [] } });
    expect(one.text()).toContain('1 table shown'); expect(one.text()).toContain('1 relationship');
    expect(one.text()).not.toContain('1 tables'); expect(one.text()).not.toContain('1 relationships');
    expect(one.attributes('aria-live')).toBe('polite');
    const many = mount(StatusStrip, { props: { shown: 5, hidden: 0, edges: 3, chips: [] } });
    expect(many.text()).toContain('5 tables shown'); expect(many.text()).toContain('3 relationships');
  });
});
