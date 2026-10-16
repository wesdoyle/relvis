// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import TableBox from '../app/components/TableBox.vue';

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
});
