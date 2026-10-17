// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument } from '@flowerd/core/browser';
import TopBar from '../app/components/TopBar.vue';
const doc = parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/tiny.json'), 'utf8')));
const withTime = (extractedAt: string) => { const d = structuredClone(doc); d.catalog.database.extractedAt = extractedAt; return d; };

describe('TopBar', () => {
  it('shows "extraction time unknown" for an invalid timestamp', () => {
    const w = mount(TopBar, { props: { doc: withTime('not a date'), mode: 'static' } });
    expect(w.text()).toContain('extraction time unknown'); expect(w.text()).not.toContain('NaN');
  });
  it('shows the date for a future timestamp', () => {
    const future = new Date(Date.now() + 5 * 864e5);
    const w = mount(TopBar, { props: { doc: withTime(future.toISOString()), mode: 'static' } });
    expect(w.text()).toContain(future.toLocaleDateString()); expect(w.text()).not.toContain('ago');
  });
  it('shows a relative time for a past timestamp', () => {
    const w = mount(TopBar, { props: { doc: withTime(new Date(Date.now() - 3 * 3.6e6).toISOString()), mode: 'static' } });
    expect(w.text()).toContain('3 h ago');
  });
});

describe('TopBar theme button', () => {
  it('names the current mode in its title and label', () => {
    for (const theme of ['system', 'dark', 'light'] as const) {
      const b = mount(TopBar, { props: { doc, mode: 'static', theme } }).find('button[aria-label^="Theme"]');
      expect(b.attributes('aria-label')).toContain(`Theme: ${theme}`); expect(b.attributes('title')).toContain(`Theme: ${theme}`);
    }
  });
});
