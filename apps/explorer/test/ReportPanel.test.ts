// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument } from '@flowerd/core/browser';
import ReportPanel from '../app/components/ReportPanel.vue';
const raw = JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/tiny.json'), 'utf8'));
const doc = parseDocument(raw);
function withWarnings(warnings: Array<{ code: string; message: string; object?: string }>) {
  const c = structuredClone(raw); c.catalog.extraction.warnings = warnings; return parseDocument(c);
}
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

describe('ReportPanel', () => {
  it('shows the summary and groups warnings by code with counts', () => {
    const w = mount(ReportPanel, { props: { doc, open: true } });
    expect(w.text()).toContain('dump_no_stats'); expect(w.text()).toContain('7 tables');
    expect(w.text()).toContain('26 columns'); expect(w.text()).toContain('16 constraints'); expect(w.text()).toContain('9 indexes'); expect(w.text()).toContain('1 type');
    expect(w.text()).toContain('tiny'); expect(w.text()).toContain('dump');
    expect(w.find('[role="dialog"]').attributes('aria-modal')).toBe('true');
    const label = w.find('[role="dialog"]').attributes('aria-labelledby');
    expect(w.find(`#${label}`).text()).toBe('Extraction report');
  });
  it('renders nothing when closed', () => {
    expect(mount(ReportPanel, { props: { doc, open: false } }).find('[role="dialog"]').exists()).toBe(false);
  });
  it('counts per code and caps large groups until Show all', async () => {
    const ws = [
      { code: 'a', message: 'one' }, { code: 'a', message: 'two' }, { code: 'b', message: 'only b' },
      ...Array.from({ length: 25 }, (_, i) => ({ code: 'big', message: `big ${i}` })),
    ];
    const w = mount(ReportPanel, { props: { doc: withWarnings(ws), open: true } });
    const heads = w.findAll('[data-group-toggle]').map((h) => h.text());
    expect(heads.find((t) => t.includes('a'))).toContain('2');
    expect(heads.find((t) => t.includes('big'))).toContain('25');
    expect(w.findAll('[data-group="a"] li')).toHaveLength(2);
    expect(w.findAll('[data-group="big"] li')).toHaveLength(0); // collapsed: more than 20
    await w.find('[data-group="big"] [data-group-toggle]').trigger('click');
    expect(w.findAll('[data-group="big"] li')).toHaveLength(20);
    await w.find('[data-group="big"] [data-show-all]').trigger('click');
    expect(w.findAll('[data-group="big"] li')).toHaveLength(25);
    await w.find('[data-group="a"] [data-group-toggle]').trigger('click');
    expect(w.findAll('[data-group="a"] li')).toHaveLength(0);
  });
  it('links a table or constraint object and emits select', async () => {
    const d = withWarnings([
      { code: 'x', message: 'table one', object: 'app.memberships' },
      { code: 'x', message: 'constraint one', object: 'app.memberships.memberships_pkey' },
      { code: 'x', message: 'unknown one', object: 'nope.nothing' },
      { code: 'x', message: 'no object' },
    ]);
    const w = mount(ReportPanel, { props: { doc: d, open: true } });
    const links = w.findAll('button.link');
    expect(links).toHaveLength(2);
    await links[1]!.trigger('click');
    expect(w.emitted('select')?.[0]).toEqual(['app.memberships']);
  });
  it('Esc closes, stops propagation, and returns focus to the opener', async () => {
    const opener = document.createElement('button'); document.body.append(opener); opener.focus();
    const w = mount(ReportPanel, { props: { doc, open: false }, attachTo: document.body });
    await w.setProps({ open: true }); await new Promise((r) => setTimeout(r));
    expect(w.find('[role="dialog"]').element.contains(document.activeElement)).toBe(true);
    const outer = vi.fn(); window.addEventListener('keydown', outer);
    await w.find('[role="dialog"]').trigger('keydown', { key: 'Escape' });
    window.removeEventListener('keydown', outer);
    expect(w.emitted('close')).toBeTruthy(); expect(outer).not.toHaveBeenCalled();
    await w.setProps({ open: false }); await new Promise((r) => setTimeout(r));
    expect(document.activeElement).toBe(opener);
    w.unmount();
  });
  it('closes on backdrop click and traps Tab', async () => {
    const w = mount(ReportPanel, { props: { doc, open: true }, attachTo: document.body });
    await new Promise((r) => setTimeout(r));
    const focusables = w.findAll('button').map((b) => b.element as HTMLElement);
    focusables.at(-1)!.focus();
    await w.find('[role="dialog"]').trigger('keydown', { key: 'Tab' });
    expect(document.activeElement).toBe(focusables[0]);
    await w.find('[role="dialog"]').trigger('keydown', { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(focusables.at(-1));
    await w.find('.report-backdrop').trigger('click');
    expect(w.emitted('close')).toBeTruthy();
    w.unmount();
  });
  it('Shift+Tab from the dialog container goes to the last control, Tab to the first', async () => {
    const w = mount(ReportPanel, { props: { doc, open: true }, attachTo: document.body });
    await new Promise((r) => setTimeout(r));
    const dialog = w.find('[role="dialog"]').element as HTMLElement;
    const focusables = w.findAll('button').map((b) => b.element as HTMLElement);
    dialog.focus(); expect(document.activeElement).toBe(dialog);
    await w.find('[role="dialog"]').trigger('keydown', { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(focusables.at(-1));
    dialog.focus();
    await w.find('[role="dialog"]').trigger('keydown', { key: 'Tab' });
    expect(document.activeElement).toBe(focusables[0]);
    w.unmount();
  });
  it('contains Esc and Tab when focus has dropped to the body', async () => {
    const w = mount(ReportPanel, { props: { doc, open: true }, attachTo: document.body });
    await new Promise((r) => setTimeout(r));
    (document.activeElement as HTMLElement).blur(); expect(document.activeElement).toBe(document.body);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(w.find('[role="dialog"]').element.contains(document.activeElement)).toBe(true);
    (document.activeElement as HTMLElement).blur();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(w.emitted('close')).toHaveLength(1);
    await w.setProps({ open: false });
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(w.emitted('close')).toHaveLength(1);
    w.unmount();
  });
  it('copies the warnings as JSON and confirms', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const w = mount(ReportPanel, { props: { doc, open: true } });
    await w.find('[data-copy]').trigger('click'); await new Promise((r) => setTimeout(r));
    expect(JSON.parse(writeText.mock.calls[0]![0])).toEqual(doc.catalog.extraction.warnings);
    expect(w.find('[role="status"]').text()).toContain('Copied');
  });
  it('reports failure when the clipboard rejects or is unavailable', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    const w = mount(ReportPanel, { props: { doc, open: true } });
    await w.find('[data-copy]').trigger('click'); await new Promise((r) => setTimeout(r));
    expect(w.find('[role="status"]').text()).toContain("Couldn't copy");
    vi.stubGlobal('navigator', { ...navigator, clipboard: undefined });
    const w2 = mount(ReportPanel, { props: { doc, open: true } });
    await w2.find('[data-copy]').trigger('click'); await new Promise((r) => setTimeout(r));
    expect(w2.find('[role="status"]').text()).toContain('not available');
  });
});
