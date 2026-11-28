// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import StatusStrip from '../app/components/StatusStrip.vue';

describe('StatusStrip', () => {
  it('pluralizes counts and is a polite live region', () => {
    const one = mount(StatusStrip, { props: { counts: { tables: 1, hidden: 0, edges: 1 }, chips: [] } });
    expect(one.text()).toContain('1 table shown'); expect(one.text()).toContain('1 relationship');
    expect(one.text()).not.toContain('1 tables'); expect(one.text()).not.toContain('1 relationships');
    expect(one.attributes('aria-live')).toBe('polite');
    const many = mount(StatusStrip, { props: { counts: { tables: 5, hidden: 2, edges: 3 }, chips: [] } });
    expect(many.text()).toContain('5 tables shown'); expect(many.text()).toContain('3 relationships'); expect(many.text()).toContain('2 hidden');
  });
  it('shows no counts while the view is laid out', () => {
    expect(mount(StatusStrip, { props: { counts: null, chips: [] } }).text()).not.toContain('shown');
  });
  it('renders the coverage line only when given one', () => {
    const text = 'Usage counters cover 212 days (since 2026-03-18) · read from primary · PostgreSQL 16';
    const on = mount(StatusStrip, { props: { counts: null, chips: [], coverage: text } });
    expect(on.get('[data-coverage]').text()).toBe(text);
    expect(mount(StatusStrip, { props: { counts: null, chips: [], coverage: null } }).find('[data-coverage]').exists()).toBe(false);
  });
});
