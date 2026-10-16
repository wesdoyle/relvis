// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument, type SchemaDocument } from '@flowerd/core/browser';
import Inspector from '../app/components/Inspector.vue';
const doc = parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/tiny.json'), 'utf8')));
const base = { doc, notes: {}, hiddenTables: new Set<string>(), pinned: new Set<string>() };

describe('Inspector', () => {
  it('shows an empty hint without a selection', () => {
    expect(mount(Inspector, { props: { ...base, sel: null } }).text()).toContain('Select a table');
  });
  it('shows table details with references in and out', async () => {
    const w = mount(Inspector, { props: { ...base, sel: 'app.users' } });
    expect(w.text()).toContain('People who can log in');
    expect(w.find('[data-ref-in="app.teams.teams_owner_fk"]').exists()).toBe(true);
    await w.find('[data-ref-in="app.teams.teams_owner_fk"]').trigger('click');
    expect(w.emitted('focus')?.[0]).toEqual(['app.teams']);
    expect(w.find('pre').text()).toContain('CREATE TABLE app.users');
  });
  it('column rows are focusable buttons that select the column', async () => {
    const w = mount(Inspector, { props: { ...base, sel: 'app.users' } });
    const rows = w.findAll('[data-col]');
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.every((r) => r.element.tagName === 'BUTTON' && r.attributes('tabindex') !== '-1')).toBe(true);
    await rows[0]!.trigger('click');
    expect(w.emitted('select')?.[0]).toEqual([`app.users.${rows[0]!.attributes('data-col')}`]);
  });
  it('emits table actions with the table id', async () => {
    const w = mount(Inspector, { props: { ...base, sel: 'app.users' } });
    const click = async (label: string) => { await w.findAll('.actions button').find((b) => b.text().startsWith(label))!.trigger('click'); };
    await click('Hide'); await click('Pin'); await click('Find path'); await click('Focus');
    expect(w.emitted('toggleHidden')?.[0]).toEqual(['app.users']);
    expect(w.emitted('togglePinned')?.[0]).toEqual(['app.users']);
    expect(w.emitted('startPath')?.[0]).toEqual(['app.users']);
    expect(w.emitted('focus')?.[0]).toEqual(['app.users']);
  });
  it('labels the hide button Show for a hidden table', () => {
    const w = mount(Inspector, { props: { ...base, sel: 'app.users', hiddenTables: new Set(['app.users']) } });
    expect(w.findAll('.actions button').some((b) => b.text() === 'Show')).toBe(true);
  });
  it('shows column details', () => {
    const w = mount(Inspector, { props: { ...base, sel: 'app.tasks.assignee_id' } });
    expect(w.text()).toContain('assignee_id'); expect(w.text()).toContain('nullable'); expect(w.text()).toContain('tasks_assignee_fk');
  });
  it('emits note with the table id and with the column key', async () => {
    const t = mount(Inspector, { props: { ...base, sel: 'app.users' } });
    await t.find('textarea').setValue('hello');
    expect(t.emitted('note')?.[0]).toEqual(['app.users', 'hello']);
    const c = mount(Inspector, { props: { ...base, sel: 'app.tasks.assignee_id' } });
    await c.find('textarea').setValue('x');
    expect(c.emitted('note')?.[0]).toEqual(['app.tasks.assignee_id', 'x']);
  });
  it('renders notes as text, never HTML', () => {
    const w = mount(Inspector, { props: { ...base, sel: 'app.users', notes: { 'app.users': '<script>alert(1)</script>' } } });
    expect(w.find('script').exists()).toBe(false);
    expect((w.find('textarea').element as HTMLTextAreaElement).value).toBe('<script>alert(1)</script>');
  });
  it('relationship selection shows cardinality and actions', () => {
    const w = mount(Inspector, { props: { ...base, sel: 'rel:app.teams.teams_created_by_fk' } });
    expect(w.text()).toContain('set null'); expect(w.text()).toContain('audit');
  });
  it('lists partitions compactly with a count and the first five', () => {
    const parent = doc.catalog.tables[0]!;
    const parts = Array.from({ length: 8 }, (_, i) => ({ ...parent, id: `app.part_${i}`, name: `part_${i}`, kind: 'partition' as const, partitionOf: parent.id, partitionBound: 'FOR VALUES', inherits: [] }));
    const d: SchemaDocument = { ...doc, catalog: { ...doc.catalog, tables: [...doc.catalog.tables, ...parts] } };
    const w = mount(Inspector, { props: { ...base, doc: d, sel: parent.id } });
    expect(w.text()).toContain('8 children');
    expect(w.findAll('li button.mono').filter((b) => b.text().startsWith('app.part_'))).toHaveLength(5);
    expect(w.text()).toContain('and 3 more');
  });
  it('mutes unknown column types of views', () => {
    const t = doc.catalog.tables[0]!;
    const view = { ...t, id: 'app.v_x', name: 'v_x', kind: 'view' as const };
    const col = { ...doc.catalog.columns.find((c) => c.table === t.id)!, table: view.id, type: 'unknown' };
    const d: SchemaDocument = { ...doc, catalog: { ...doc.catalog, tables: [...doc.catalog.tables, view], columns: [...doc.catalog.columns, col] } };
    const w = mount(Inspector, { props: { ...base, doc: d, sel: view.id } });
    expect(w.find('.type.unknown').exists()).toBe(true);
  });
  it('shows cluster and type selections', () => {
    const c = doc.analysis.clusters[0]!;
    expect(mount(Inspector, { props: { ...base, sel: c.id } }).text()).toContain(c.name);
    const ty = doc.catalog.types[0];
    if (ty) expect(mount(Inspector, { props: { ...base, sel: ty.id } }).text()).toContain(ty.id);
  });
});
