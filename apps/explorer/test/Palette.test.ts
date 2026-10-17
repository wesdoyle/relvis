// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument } from '@verdant/core/browser';
import Palette from '../app/components/Palette.vue';
const doc = parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/tiny.json'), 'utf8')));

describe('Palette', () => {
  it('types, navigates with arrows, picks with Enter and Shift-Enter, closes with Esc', async () => {
    const w = mount(Palette, { props: { doc, open: true, initialQuery: '' }, attachTo: document.body });
    const input = w.find('input'); await input.setValue('te');
    expect(w.findAll('[data-hit]').length).toBeGreaterThan(1);
    await input.trigger('keydown', { key: 'ArrowDown' }); await input.trigger('keydown', { key: 'Enter' });
    expect(w.emitted('pick')?.[0]?.[1]).toEqual({ shift: false });
    await input.trigger('keydown', { key: 'Enter', shiftKey: true });
    expect(w.emitted('pick')?.[1]?.[1]).toEqual({ shift: true });
    await input.trigger('keydown', { key: 'Escape' }); expect(w.emitted('close')).toBeTruthy();
    w.unmount();
  });
  it('exposes combobox/listbox semantics and moves aria-activedescendant with the cursor', async () => {
    const w = mount(Palette, { props: { doc, open: true, initialQuery: '' }, attachTo: document.body });
    const input = w.find('input'); await input.setValue('te');
    expect(input.attributes('role')).toBe('combobox');
    expect(input.attributes('aria-expanded')).toBe('true');
    const list = w.find('[role="listbox"]');
    expect(input.attributes('aria-controls')).toBe(list.attributes('id'));
    const opts = w.findAll('[role="option"]');
    expect(opts[0]!.attributes('aria-selected')).toBe('true');
    expect(input.attributes('aria-activedescendant')).toBe(opts[0]!.attributes('id'));
    await input.trigger('keydown', { key: 'ArrowDown' });
    const after = w.findAll('[role="option"]');
    expect(after[1]!.attributes('aria-selected')).toBe('true'); expect(after[0]!.attributes('aria-selected')).toBe('false');
    expect(input.attributes('aria-activedescendant')).toBe(after[1]!.attributes('id'));
    w.unmount();
  });
  it('seeds the query from initialQuery, reports typing, and restores focus on close', async () => {
    const opener = document.createElement('button'); document.body.appendChild(opener); opener.focus();
    const w = mount(Palette, { props: { doc, open: false, initialQuery: 'users' }, attachTo: document.body });
    await w.setProps({ open: true }); await nextTick();
    expect((w.find('input').element as HTMLInputElement).value).toBe('users');
    expect(document.activeElement).toBe(w.find('input').element);
    await w.find('input').setValue('teams');
    expect(w.emitted('query')?.at(-1)).toEqual(['teams']);
    await w.setProps({ open: false }); await nextTick();
    expect(document.activeElement).toBe(opener);
    w.unmount(); opener.remove();
  });
});

describe('Palette keyboard and aria details', () => {
  it('handles Esc on the dialog container, traps Tab, ignores IME Enter, and passes shift on click', async () => {
    const w = mount(Palette, { props: { doc, open: true, initialQuery: 'te' }, attachTo: document.body });
    await w.find('[role="dialog"]').trigger('keydown', { key: 'Escape' }); expect(w.emitted('close')).toBeTruthy();
    const input = w.find('input'); (input.element as HTMLInputElement).blur();
    await w.find('[role="dialog"]').trigger('keydown', { key: 'Tab' }); expect(document.activeElement).toBe(input.element);
    await input.trigger('keydown', { key: 'Enter', isComposing: true }); expect(w.emitted('pick')).toBeUndefined();
    await w.find('[role="option"]').trigger('click', { shiftKey: true }); expect(w.emitted('pick')?.[0]?.[1]).toEqual({ shift: true });
    await input.setValue('zzzzqqq'); expect(input.attributes('aria-expanded')).toBe('false');
    w.unmount();
  });
  it('contains Esc and Tab when focus has dropped to the body', async () => {
    const w = mount(Palette, { props: { doc, open: true, initialQuery: '' }, attachTo: document.body });
    await new Promise((r) => setTimeout(r));
    (document.activeElement as HTMLElement).blur(); expect(document.activeElement).toBe(document.body);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(w.find('input').element);
    (document.activeElement as HTMLElement).blur();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(w.emitted('close')).toHaveLength(1);
    w.unmount();
  });
});
