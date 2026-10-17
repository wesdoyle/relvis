import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Spec 10: WCAG AA in both themes. Text needs 4.5:1; edges and other UI graphics need 3:1 (WCAG 1.4.11). Dimmed
// (faded) edges are the inactive state and are exempt.
const css = readFileSync(resolve(process.cwd(), 'app/assets/css/main.css'), 'utf8');
function tokens(block: string): Record<string, string> {
  return Object.fromEntries([...block.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1]!, m[2]!]));
}
const light = tokens(css.slice(css.indexOf(':root {'), css.indexOf('}', css.indexOf(':root {'))));
const darkStart = css.indexOf(':root[data-theme="dark"] {');
const dark = tokens(css.slice(darkStart, css.indexOf('}', darkStart)));
const lum = (h: string) => {
  const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
};
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };

describe('theme contrast (WCAG AA)', () => {
  it('the system-preference dark block and the manual dark override define the same colours', () => {
    const start = css.indexOf(':root:not([data-theme="light"]) {');
    expect(tokens(css.slice(start, css.indexOf('}', start)))).toEqual(dark);
  });
  for (const [name, t] of [['light', light], ['dark', dark]] as const) {
    it(`${name}: text, muted text, accent and warning text reach 4.5:1 on the backgrounds they are drawn on`, () => {
      for (const fg of ['text', 'text-muted', 'accent', 'warn']) for (const bg of ['bg', 'surface', 'accent-soft'])
        expect(ratio(t[fg]!, t[bg]!), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(t['on-accent']!, t['accent']!), 'on-accent on accent').toBeGreaterThanOrEqual(4.5);
    });
    it(`${name}: overview count pills (--bg on --text) reach 4.5:1; chip labels use --text on the bands, checked below`, () => {
      expect(ratio(t['bg']!, t['text']!), 'bg on text').toBeGreaterThanOrEqual(4.5);
    });
    it(`${name}: tile text and overview chip labels reach 4.5:1 on every cleanup-lens band`, () => {
      for (const n of [1, 2, 3, 4]) {
        expect(t[`cleanup-${n}`], `cleanup-${n} defined`).toBeDefined();
        expect(ratio(t['text']!, t[`cleanup-${n}`]!), `text on cleanup-${n}`).toBeGreaterThanOrEqual(4.5);
      }
    });
    it(`${name}: edges reach 3:1 on the canvas and table boxes`, () => {
      for (const bg of ['bg', 'surface']) expect(ratio(t['edge']!, t[bg]!), `edge on ${bg}`).toBeGreaterThanOrEqual(3);
    });
  }
});
