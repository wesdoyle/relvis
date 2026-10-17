// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import TableBox from '../app/components/TableBox.vue';
import { tableSize } from '../app/utils/geometry';

const table = { id: 'app.users', schema: 'app', name: 'users', kind: 'table' as const, comment: 'People', rowEstimate: 1200, sizeBytes: null, partitionOf: null, partitionBound: null, inherits: [] };
const col = (name: string, type: string, nullable = true) => ({ table: 'app.users', ordinal: 1, name, type, nullable, default: null, identity: null, generated: null, comment: null, sequence: null });
const base = { table, columns: [col('id', 'integer', false), col('email', 'text', false), col('created_by', 'integer')], foldedCount: 0, width: 220, height: 100, hue: 'var(--c0)', selected: false, dimmed: false, pkColumns: new Set(['id']), fkColumns: new Set(['created_by']), indexedColumns: new Set(['email']), auditColumns: new Set(['created_by']) };
const mountSvg = (props: Record<string, unknown>) => mount({ components: { TableBox }, template: '<svg><TableBox v-bind="p" /></svg>', setup: () => ({ p: props }) });

describe('TableBox', () => {
  it('full LOD renders name, every column, type, and glyphs', () => {
    const w = mountSvg({ ...base, lod: 'full' });
    expect(w.text()).toContain('users'); expect(w.text()).toContain('email'); expect(w.text()).toContain('text');
    expect(w.find('[data-glyph="pk"]').exists()).toBe(true); expect(w.find('[data-glyph="fk"]').exists()).toBe(true);
    expect(w.findAll('[data-notnull]').length).toBe(2);
    expect(w.find('[data-column="created_by"]').classes()).toContain('audit');
  });
  it('names LOD renders the header only', () => {
    const w = mountSvg({ ...base, lod: 'names' });
    expect(w.text()).toContain('users'); expect(w.text()).not.toContain('email');
  });
  it('blocks LOD renders no text', () => { expect(mountSvg({ ...base, lod: 'blocks' }).text().trim()).toBe(''); });
  it('fold row and hub badge render and emit', async () => {
    const w = mountSvg({ ...base, lod: 'full', foldedCount: 7, hubBadge: 37 });
    expect(w.text()).toContain('+7 columns'); expect(w.text()).toContain('+37');
    await w.find('[data-fold]').trigger('click'); expect(w.findComponent(TableBox).emitted('toggle-fold')).toBeTruthy();
    await w.find('[data-hub]').trigger('click'); expect(w.findComponent(TableBox).emitted('expand-hub')).toBeTruthy();
  });
  it('truncated label is a muted group without a background rect', () => {
    const w = mountSvg({ ...base, lod: 'full', truncated: 4 });
    const g = w.find('[data-truncated]');
    expect(g.text()).toContain('+4 more'); expect(g.classes()).toContain('muted'); expect(g.find('rect').exists()).toBe(false);
  });
  it('non-table kinds render an SVG kind glyph with a title', () => {
    const w = mountSvg({ ...base, table: { ...table, kind: 'view' as const }, lod: 'full' });
    expect(w.find('[data-kind="view"]').exists()).toBe(true); expect(w.find('[data-kind="view"] title').text()).toBe('view');
    expect(mountSvg({ ...base, lod: 'full' }).find('[data-kind]').exists()).toBe(false);
  });
  it('a PK+FK column shows both glyphs and every name shifts right', () => {
    const w = mountSvg({ ...base, lod: 'full', pkColumns: new Set(['id']), fkColumns: new Set(['id', 'created_by']) });
    expect(w.findAll('[data-column="id"] [data-glyph]').length).toBe(2);
    expect(w.find('[data-column="email"] .colname').attributes('x')).toBe('34');
  });
  it('highlighted columns get the hl class', () => {
    const w = mountSvg({ ...base, lod: 'full', highlightedColumns: new Set(['created_by']) });
    expect(w.find('[data-column="created_by"]').classes()).toContain('hl');
    expect(w.find('[data-column="email"]').classes()).not.toContain('hl');
  });
  it('pointerenter/pointerleave listeners fall through to the root data-table group', async () => {
    let enters = 0, leaves = 0;
    const w = mountSvg({ ...base, lod: 'full', onPointerenter: () => enters++, onPointerleave: () => leaves++ });
    await w.find('[data-table]').trigger('pointerenter'); await w.find('[data-table]').trigger('pointerleave');
    expect([enters, leaves]).toEqual([1, 1]);
  });
  it('a header-only box draws no header separator (it would overhang the rounded bottom corners)', () => {
    expect(mountSvg({ ...base, lod: 'full', columns: [], height: 34 }).find('.sep').exists()).toBe(false);
    expect(mountSvg({ ...base, lod: 'full' }).find('.sep').exists()).toBe(true);
  });
  it('truncated label is right-aligned inside the box width so edges beside the box do not cross it', () => {
    const t = mountSvg({ ...base, lod: 'full', truncated: 136 }).find('[data-truncated] text');
    expect(t.attributes('text-anchor')).toBe('end');
    expect(mountSvg({ ...base, lod: 'full', truncated: 136 }).find('[data-truncated]').attributes('transform')).toBe('translate(218 114)');
  });
  it('showSchema renders a muted "schema." tspan before the name; without it the name stands alone', () => {
    const w = mountSvg({ ...base, lod: 'full', showSchema: true });
    const name = w.find('text.name');
    expect(name.find('tspan.schema').text()).toBe('app.'); expect(name.text()).toBe('app.users');
    expect(mountSvg({ ...base, lod: 'full' }).find('text.name tspan').exists()).toBe(false);
    expect(mountSvg({ ...base, lod: 'full' }).find('text.name').text()).toBe('users');
  });
  it('a focused table box: Enter focuses the table, Space selects it (as map tiles do)', async () => {
    const w = mountSvg({ ...base, lod: 'full', tabStop: true });
    const g = w.find('g.table');
    expect(g.attributes('tabindex')).toBe('0'); expect(g.attributes('role')).toBe('button');
    await g.trigger('keydown', { key: ' ' });
    await g.trigger('keydown', { key: 'Enter' });
    const tb = w.findComponent(TableBox);
    expect(tb.emitted('select')).toHaveLength(1); expect(tb.emitted('focus')).toHaveLength(1);
  });
  it('ghost adds the ghost class and a badge', () => {
    const w = mountSvg({ ...base, lod: 'full', ghost: true });
    expect(w.find('g.table').classes()).toContain('ghost');
    expect(w.find('[data-badge="ghost"]').exists()).toBe(true);
    expect(mountSvg({ ...base, lod: 'full' }).find('g.table').classes()).not.toContain('ghost');
  });
  it('a subtitle is a second line in the header, next to the row estimate; the box size props are untouched', () => {
    const w = mountSvg({ ...base, lod: 'full', subtitle: 'no reads in 212 days', subtitleTitle: 'No reads in 212 days (counters since 2026-03-18).' });
    expect(w.find('[data-subtitle]').text()).toContain('no reads in 212 days');
    expect(w.find('[data-subtitle] title').text()).toBe('No reads in 212 days (counters since 2026-03-18).');
    expect(w.find('.rows').exists()).toBe(true);
    expect(w.find('rect.body').attributes('height')).toBe('100');
    const plain = mountSvg({ ...base, lod: 'full' });
    expect(plain.find('[data-subtitle]').exists()).toBe(false); expect(plain.find('.rows').exists()).toBe(true);
    expect(mountSvg({ ...base, lod: 'names', subtitle: 'empty' }).find('[data-subtitle]').exists()).toBe(false);
  });
  it('marks the rows of columns that lead an unused index', () => {
    const w = mountSvg({ ...base, lod: 'full', unusedIndexColumns: new Set(['email']) });
    const mark = w.find('[data-column="email"] [data-mark="unused-index"]');
    expect(mark.exists()).toBe(true); expect(mark.find('title').text()).toBe('Unused index');
    expect(w.findAll('[data-mark="unused-index"]')).toHaveLength(1);
  });
  it('a subtitle too long for the box is cut with an ellipsis as a fallback', () => {
    const long = 'writes, no reads in at least 212 days and then some more words';
    const t = mountSvg({ ...base, lod: 'full', subtitle: long }).find('[data-subtitle]');
    const shown = t.text().slice(long.length);
    expect(shown.endsWith('\u2026')).toBe(true); expect(shown.length).toBeLessThan(long.length);
  });
  it('the unused-index mark sits after the column name and clear of a long type; a folded leading column marks the fold row', () => {
    const type = 'timestamp with time zone';
    const cols = [col('id', 'integer', false), col('last_login_at_something', type)];
    const { width } = tableSize(table, cols, { folded: false });
    const w = mountSvg({ ...base, columns: cols, width, lod: 'full', unusedIndexColumns: new Set(['last_login_at_something']) });
    const x = Number(/translate\(([\d.]+)/.exec(w.find('[data-mark]').attributes('transform'))![1]);
    expect(x + 4).toBeLessThan(width - 10 - type.length * 6.6);
    const f = mountSvg({ ...base, foldedCount: 3, lod: 'full', unusedIndexFolded: ['idx_a', 'idx_b'] });
    const mark = f.find('[data-fold] [data-mark="unused-index"]');
    expect(mark.exists()).toBe(true); expect(mark.find('title').text()).toContain('idx_a, idx_b');
  });
});
