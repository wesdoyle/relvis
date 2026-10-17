// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument } from '@verdant/core/browser';
import InspectorHealth from '../app/components/InspectorHealth.vue';

const doc = parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/synthetic-500.json'), 'utf8')));
const f = doc.analysis.findings.find((x) => x.subject.kind === 'table')!;
const pagila = parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/pagila.json'), 'utf8')));
const none = new Set<string>();

describe('InspectorHealth', () => {
  it('lists findings with evidence and badges', () => {
    const w = mount(InspectorHealth, { props: { doc, table: f.subject.table, dismissed: new Set<string>() } });
    expect(w.text()).toContain('Health');
    expect(w.text()).toContain(f.summary);
    for (const e of f.evidence) expect(w.text()).toContain(e);
    expect(w.find(`[data-finding="${f.id}"] [data-severity="${f.severity}"]`).exists()).toBe(true);
    expect(w.find(`[data-finding="${f.id}"] [data-confidence="${f.confidence}"]`).exists()).toBe(true);
  });
  it('dismiss and restore', async () => {
    const w = mount(InspectorHealth, { props: { doc, table: f.subject.table, dismissed: new Set<string>() } });
    await w.find(`[data-finding="${f.id}"] button[data-action="dismiss"]`).trigger('click');
    expect(w.emitted('dismiss')?.[0]).toEqual([f.id]);
    const w2 = mount(InspectorHealth, { props: { doc, table: f.subject.table, dismissed: new Set([f.id]) } });
    expect(w2.find(`[data-finding="${f.id}"]`).text()).toContain('Dismissed');
    await w2.find(`[data-finding="${f.id}"] button[data-action="restore"]`).trigger('click');
    expect(w2.emitted('restore')?.[0]).toEqual([f.id]);
  });
  it('raw stats', () => {
    const w = mount(InspectorHealth, { props: { doc, table: f.subject.table, dismissed: new Set<string>() } });
    for (const label of ['Reads', 'Writes', 'Rows', 'Last vacuum']) expect(w.find(`[data-stat="${label}"]`).exists()).toBe(true);
    expect(w.text()).toMatch(/Usage counters cover/);
  });
  it('no stats', () => {
    const { stats: _s, ...noStats } = doc;
    const w = mount(InspectorHealth, { props: { doc: noStats as typeof doc, table: f.subject.table, dismissed: new Set<string>() } });
    expect(w.text()).toContain('No usage statistics in this document.');
    expect(w.find('[data-stat]').exists()).toBe(false);
  });
  it('dismiss and restore buttons name the rule and the subject', () => {
    const w = mount(InspectorHealth, { props: { doc, table: f.subject.table, dismissed: none } });
    expect(w.find(`[data-finding="${f.id}"] button[data-action="dismiss"]`).attributes('aria-label')).toBe(`Dismiss ${f.rule} finding for ${f.subject.id}`);
    const w2 = mount(InspectorHealth, { props: { doc, table: f.subject.table, dismissed: new Set([f.id]) } });
    expect(w2.find(`[data-finding="${f.id}"] button[data-action="restore"]`).attributes('aria-label')).toBe(`Restore ${f.rule} finding for ${f.subject.id}`);
  });
  it('a dismissed finding is marked by a label and strike-through, not by fading its text', () => {
    const w = mount(InspectorHealth, { props: { doc, table: f.subject.table, dismissed: new Set([f.id]) } });
    const li = w.find(`[data-finding="${f.id}"]`);
    expect(li.classes()).toContain('dismissed');
    expect(li.find('[data-summary]').classes()).toContain('struck');
    // The stylesheet must not lower the opacity of dismissed rows (that would take the text below AA contrast).
    const css = readFileSync(resolve(process.cwd(), 'app/components/InspectorHealth.vue'), 'utf8');
    expect(css).not.toMatch(/dismissed[^}]*opacity/);
  });
  it('stat rows show dates as YYYY-MM-DD, like the evidence lines', () => {
    const w = mount(InspectorHealth, { props: { doc: pagila, table: 'public.payment_p2022_03', dismissed: none } });
    const scan = w.findAll('dt').find((d) => d.text() === 'Last scan')!.element.nextElementSibling!.textContent!;
    expect(scan).toBe('sequential 2026-10-15 · index 2026-10-15');
  });
  it('a partition root shows its partitions\' counters rolled up and lists its partitions\' findings', () => {
    const w = mount(InspectorHealth, { props: { doc: pagila, table: 'public.payment', dismissed: none } });
    const parts = Object.entries(pagila.stats!.tables).filter(([id]) => id === 'public.payment' || id.startsWith('public.payment_p'));
    const seq = parts.reduce((n, [, s]) => n + (s.seqScan ?? 0), 0);
    const reads = w.findAll('dt').find((d) => d.text() === 'Reads')!.element.nextElementSibling!.textContent!;
    expect(reads.startsWith(`${seq.toLocaleString('en-US')} sequential`)).toBe(true);
    expect(seq).toBeGreaterThan(pagila.stats!.tables['public.payment']!.seqScan!);
    // Unused indexes on partitions are attributed to the root by the rules; a finding attributed to a partition itself
    // (a hand-added one here) must also be listed on the root, and only there and on that partition.
    const own = { id: 'empty-table:public.payment_p2022_05', rule: 'empty-table', category: 'cleanup', subject: { kind: 'table', id: 'public.payment_p2022_05', table: 'public.payment_p2022_05' }, severity: 'medium', confidence: 'medium', summary: 'empty', evidence: ['no rows'] } as const;
    const withOwn = { ...pagila, analysis: { ...pagila.analysis, findings: [...pagila.analysis.findings, own] } } as typeof pagila;
    const r = mount(InspectorHealth, { props: { doc: withOwn, table: 'public.payment', dismissed: none } });
    const expected = withOwn.analysis.findings.filter((x) => x.subject.id.startsWith('public.payment_p')).map((x) => x.id);
    expect(expected.length).toBe(4);
    expect(r.findAll('[data-finding]').map((x) => x.attributes('data-finding')).sort()).toEqual(expected.sort());
    const p = mount(InspectorHealth, { props: { doc: withOwn, table: 'public.payment_p2022_05', dismissed: none } });
    expect(p.findAll('[data-finding]').map((x) => x.attributes('data-finding'))).toEqual([own.id]);
  });
  it('a table without counters in a stats-bearing document says so', () => {
    const w = mount(InspectorHealth, { props: { doc: pagila, table: 'public.staff_list', dismissed: none } });
    expect(w.text()).toContain('No usage statistics for this table.');
    expect(w.find('[data-stat]').exists()).toBe(false);
  });
});
