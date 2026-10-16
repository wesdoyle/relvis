// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import LensSwitcher from '../app/components/LensSwitcher.vue';

describe('LensSwitcher', () => {
  it('is a labelled radiogroup with the active lens checked', () => {
    const w = mount(LensSwitcher, { props: { lens: 'structure', hasFindings: true } });
    expect(w.get('[role="radiogroup"]').attributes('aria-label')).toBe('Lens');
    const radios = w.findAll('[role="radio"]');
    expect(radios.map((r) => r.text())).toEqual(['Structure', 'Cleanup']);
    expect(radios.map((r) => r.attributes('aria-checked'))).toEqual(['true', 'false']);
  });
  it('emits change on click', async () => {
    const w = mount(LensSwitcher, { props: { lens: 'structure', hasFindings: true } });
    await w.get('[data-lens="cleanup"]').trigger('click');
    expect(w.emitted('change')).toEqual([['cleanup']]);
  });
  it('moves between options with the arrow keys', async () => {
    const w = mount(LensSwitcher, { props: { lens: 'structure', hasFindings: true } });
    await w.get('[role="radiogroup"]').trigger('keydown', { key: 'ArrowRight' });
    await w.get('[role="radiogroup"]').trigger('keydown', { key: 'ArrowLeft' });
    expect(w.emitted('change')).toEqual([['cleanup'], ['cleanup']]);
  });
  it('keeps Cleanup usable without findings and explains why it is empty', async () => {
    const w = mount(LensSwitcher, { props: { lens: 'structure', hasFindings: false } });
    expect(w.get('[data-lens="cleanup"]').attributes('title')).toBe('No findings in this document');
    expect(w.get('[data-lens="structure"]').attributes('title')).toBeUndefined();
    await w.get('[data-lens="cleanup"]').trigger('click');
    expect(w.emitted('change')).toEqual([['cleanup']]);
  });
});
