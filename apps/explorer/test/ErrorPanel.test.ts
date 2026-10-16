// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import ErrorPanel from '../app/components/ErrorPanel.vue';

describe('ErrorPanel', () => {
  it('shows the host and database of a live-mode failure', () => {
    const w = mount(ErrorPanel, { props: { error: { kind: 'server', message: 'connection refused', host: 'db.example.com:5433', database: 'sales' } } });
    expect(w.find('[data-target]').text()).toBe('Host: db.example.com:5433 · Database: sales');
  });
  it('shows whichever of host and database is known, and nothing when neither is', () => {
    expect(mount(ErrorPanel, { props: { error: { kind: 'server', message: 'x', database: 'sales' } } }).find('[data-target]').text()).toBe('Database: sales');
    expect(mount(ErrorPanel, { props: { error: { kind: 'server', message: 'x' } } }).find('[data-target]').exists()).toBe(false);
  });
});
