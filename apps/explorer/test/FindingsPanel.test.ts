// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { nextTick } from 'vue';
import { coverageLine, formatFindingsMarkdown, parseDocument, type Finding, type SchemaDocument } from '@flowerd/core/browser';
import FindingsPanel from '../app/components/FindingsPanel.vue';

const base = JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/tiny.json'), 'utf8')) as SchemaDocument;
const F = (id: string, rule: Finding['rule'], kind: Finding['subject']['kind'], subject: string, table: string, severity: Finding['severity'], confidence: Finding['confidence']): Finding =>
  ({ id, rule, category: 'cleanup', subject: { kind, id: subject, table }, severity, confidence, summary: `summary of ${id}`, evidence: [`evidence of ${id}`] });
const findings: Finding[] = [
  // Listed out of the formatter's order so the test shows the panel reorders them.
  F('empty-table:app.teams', 'empty-table', 'table', 'app.teams', 'app.teams', 'medium', 'medium'),
  F('unused-index:app.users.users_email_key', 'unused-index', 'index', 'app.users.users_email_key', 'app.users', 'high', 'medium'),
  F('unused-table:app.teams', 'unused-table', 'table', 'app.teams', 'app.teams', 'high', 'high'),
  F('unused-table:app.projects', 'unused-table', 'table', 'app.projects', 'app.projects', 'low', 'low'),
  F('orphan-table:app.profiles', 'orphan-table', 'table', 'app.profiles', 'app.profiles', 'low', 'high'),
];
const doc = parseDocument({ ...base, analysis: { ...base.analysis, findings } });

let w: VueWrapper | null = null;
afterEach(() => { w?.unmount(); w = null; vi.restoreAllMocks(); });
const mountPanel = (dismissed = new Set<string>()) => { w = mount(FindingsPanel, { props: { doc, dismissed, clusterNames: {} }, attachTo: document.body }); return w; };
const rows = () => w!.findAll('button[data-finding]');
const ids = () => rows().map((r) => r.attributes('data-finding'));
const flushAll = async () => { for (let i = 0; i < 4; i++) { await Promise.resolve(); await nextTick(); } };

describe('FindingsPanel', () => {
  it('shows the coverage line at the top', () => {
    mountPanel();
    const first = w!.find('[data-coverage]');
    expect(first.text()).toBe(coverageLine(doc));
    // Above the filters and the list.
    const html = w!.html();
    expect(html.indexOf('data-coverage')).toBeLessThan(html.indexOf('data-finding'));
  });
  it('groups findings under rule headings in the formatter\'s order, each heading with a count', () => {
    mountPanel();
    const headings = w!.findAll('[data-rule-heading]').map((h) => [h.attributes('data-rule-heading'), h.text()]);
    expect(headings).toEqual([
      ['unused-table', 'Unused tables (2)'], ['unused-index', 'Unused indexes (1)'], ['empty-table', 'Empty tables (1)'], ['orphan-table', 'Orphan tables (1)'],
    ]);
    // Within a group: severity, then confidence.
    expect(ids()).toEqual(['unused-table:app.teams', 'unused-table:app.projects', 'unused-index:app.users.users_email_key', 'empty-table:app.teams', 'orphan-table:app.profiles']);
  });
  it('rows show subject id, summary, severity and confidence', () => {
    mountPanel();
    const r = w!.find('button[data-finding="unused-index:app.users.users_email_key"]');
    expect(r.text()).toContain('app.users.users_email_key');
    expect(r.text()).toContain('summary of unused-index:app.users.users_email_key');
    expect(r.find('[data-severity="high"]').text()).toContain('high');
    expect(r.find('[data-confidence="medium"]').text()).toContain('medium');
  });
  it('"Minimum severity" filters rows; "Include low confidence" (on by default) toggles low-confidence rows', async () => {
    mountPanel();
    const sel = w!.find('select[data-filter="severity"]');
    expect(w!.find(`label[for="${sel.attributes('id')}"]`).text()).toBe('Minimum severity');
    await sel.setValue('medium');
    expect(ids()).toEqual(['unused-table:app.teams', 'unused-index:app.users.users_email_key', 'empty-table:app.teams']);
    await sel.setValue('high');
    expect(ids()).toEqual(['unused-table:app.teams', 'unused-index:app.users.users_email_key']);
    await sel.setValue('low');
    const low = w!.find('input[type="checkbox"][data-filter="low-confidence"]');
    expect(low.element.closest('label')!.textContent).toContain('Include low confidence');
    expect((low.element as HTMLInputElement).checked).toBe(true);
    expect(ids()).toContain('unused-table:app.projects');
    await low.setValue(false);
    expect(ids()).not.toContain('unused-table:app.projects');
    expect(ids()).toHaveLength(4);
  });
  it('clicking a table row emits focus(subject.table) and select(subject.id); an index row emits focus and select of the index\'s table', async () => {
    mountPanel();
    await w!.find('button[data-finding="unused-table:app.teams"]').trigger('click');
    expect(w!.emitted('focus')).toEqual([['app.teams']]);
    expect(w!.emitted('select')).toEqual([['app.teams']]);
    await w!.find('button[data-finding="unused-index:app.users.users_email_key"]').trigger('click');
    expect(w!.emitted('focus')![1]).toEqual(['app.users']);
    expect(w!.emitted('select')![1]).toEqual(['app.users']);
  });
  it('Dismiss emits dismiss(id); dismissed rows are hidden unless "Show dismissed" is checked, then show "Restore"', async () => {
    mountPanel();
    const dismissBtn = w!.find('[data-row="unused-table:app.teams"] button[data-action="dismiss"]');
    expect(dismissBtn.attributes('aria-label')).toBe('Dismiss unused-table finding for app.teams');
    await dismissBtn.trigger('click');
    expect(w!.emitted('dismiss')).toEqual([['unused-table:app.teams']]);
    await w!.setProps({ dismissed: new Set(['unused-table:app.teams']) });
    expect(ids()).not.toContain('unused-table:app.teams');
    expect(w!.find('[data-rule-heading="unused-table"]').text()).toBe('Unused tables (1)');
    await w!.find('input[type="checkbox"][data-filter="show-dismissed"]').setValue(true);
    expect(ids()).toContain('unused-table:app.teams');
    const row = w!.find('[data-row="unused-table:app.teams"]');
    expect(row.text()).toContain('Dismissed');
    expect(row.find('button[data-action="dismiss"]').exists()).toBe(false);
    const restore = row.find('button[data-action="restore"]');
    expect(restore.text()).toBe('Restore');
    expect(restore.attributes('aria-label')).toBe('Restore unused-table finding for app.teams');
    await restore.trigger('click');
    expect(w!.emitted('restore')).toEqual([['unused-table:app.teams']]);
  });
  it('"Copy as Markdown" writes the formatter\'s Markdown with the current filters and dismissals and shows "Copied"', async () => {
    const writeText = vi.fn(async (_s: string) => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    mountPanel(new Set(['unused-table:app.teams']));
    await w!.find('select[data-filter="severity"]').setValue('medium');
    await w!.find('input[data-filter="low-confidence"]').setValue(false);
    await w!.find('button[data-action="copy"]').trigger('click'); await flushAll();
    expect(writeText).toHaveBeenCalledWith(formatFindingsMarkdown(doc, { exclude: new Set(['unused-table:app.teams']), minSeverity: 'medium', includeLowConfidence: false }));
    expect(w!.find('[data-copy-status]').text()).toBe('Copied');
  });
  it('a clipboard failure shows a message', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('denied'); } } });
    mountPanel();
    await w!.find('button[data-action="copy"]').trigger('click'); await flushAll();
    expect(w!.find('[data-copy-status]').text()).toMatch(/Couldn't copy/);
  });
  it('keyboard: the list is a single tab stop; ArrowDown/ArrowUp move between rows; Enter emits focus', async () => {
    mountPanel();
    const tabbable = w!.findAll('[data-list] button').filter((b) => b.attributes('tabindex') === '0');
    expect(tabbable.map((b) => b.attributes('data-finding'))).toEqual(['unused-table:app.teams']);
    (rows()[0]!.element as HTMLElement).focus();
    await rows()[0]!.trigger('keydown', { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rows()[1]!.element);
    await rows()[1]!.trigger('keydown', { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rows()[2]!.element);
    await rows()[2]!.trigger('keydown', { key: 'ArrowUp' });
    expect(document.activeElement).toBe(rows()[1]!.element);
    // The tab stop follows focus.
    expect(w!.findAll('[data-list] button').filter((b) => b.attributes('tabindex') === '0').map((b) => b.attributes('data-finding'))).toEqual([ids()[1]]);
    await rows()[1]!.trigger('keydown', { key: 'Enter' });
    expect(w!.emitted('focus')).toEqual([['app.projects']]);
    expect(w!.emitted('select')).toEqual([['app.projects']]);
    // ArrowRight reaches the row's Dismiss button, ArrowLeft returns.
    await rows()[1]!.trigger('keydown', { key: 'ArrowRight' });
    expect((document.activeElement as HTMLElement).dataset.action).toBe('dismiss');
    await w!.find('[data-row="unused-table:app.projects"] button[data-action="dismiss"]').trigger('keydown', { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(rows()[1]!.element);
  });
  it('after Dismiss hides a row, focus moves to the next row, the previous one when it was last, else the list', async () => {
    const dismissed = new Set<string>();
    mountPanel(dismissed);
    const dismissVia = async (id: string) => {
      const btn = w!.find(`[data-row="${id}"] button[data-action="dismiss"]`);
      (btn.element as HTMLElement).focus();
      await btn.trigger('click');
      dismissed.add(id);
      await w!.setProps({ dismissed: new Set(dismissed) }); await flushAll();
    };
    const order = ids();
    await dismissVia(order[1]!);
    expect(document.activeElement).toBe(w!.find(`button[data-finding="${order[2]}"]`).element);
    await dismissVia(order.at(-1)!);
    expect(document.activeElement).toBe(w!.find(`button[data-finding="${order.at(-2)}"]`).element);
    for (const id of [order[0]!, order[2]!, order[3]!]) await dismissVia(id);
    expect(rows()).toHaveLength(0);
    expect(document.activeElement).toBe(w!.find('[data-list]').element);
  });
  it('with "Show dismissed" on, a note says dismissed findings are not exported', async () => {
    mountPanel();
    expect(w!.find('[data-export-note]').exists()).toBe(false);
    await w!.find('input[data-filter="show-dismissed"]').setValue(true);
    expect(w!.find('[data-export-note]').text()).toBe('Dismissed findings are not exported.');
  });
  it('says so when nothing passes the filters', async () => {
    mountPanel(new Set(findings.map((f) => f.id)));
    expect(rows()).toHaveLength(0);
    expect(w!.text()).toContain('No findings match these filters.');
  });
});
