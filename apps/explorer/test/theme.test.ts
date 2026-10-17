import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../app/assets/css/main.css', import.meta.url), 'utf8');
const tableBox = readFileSync(new URL('../app/components/TableBox.vue', import.meta.url), 'utf8');

/** Every value of a custom property, in source order: light root, dark media block, explicit dark theme. */
const values = (name: string) => [...css.matchAll(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`, 'g'))].map((m) => m[1]!);
const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
};
const contrast = (a: string, b: string) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi! + 0.05) / (lo! + 0.05); };

describe('theme tokens', () => {
  it('--on-accent is defined in every theme block and reads at >= 4.5:1 on --accent', () => {
    const accent = values('--accent'); const on = values('--on-accent');
    expect(on).toHaveLength(3); expect(accent).toHaveLength(3);
    for (let i = 0; i < 3; i++) expect(contrast(on[i]!, accent[i]!)).toBeGreaterThanOrEqual(4.5);
  });
  it('the hub badge text uses --on-accent', () => {
    expect(tableBox).toMatch(/\.badge:not\(\.muted\) text \{ fill: var\(--on-accent\); \}/);
  });
});
