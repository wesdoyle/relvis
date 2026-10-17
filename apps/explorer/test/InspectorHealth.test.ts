// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument } from '@flowerd/core/browser';
import InspectorHealth from '../app/components/InspectorHealth.vue';

const doc = parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/synthetic-500.json'), 'utf8')));
const f = doc.analysis.findings.find((x) => x.subject.kind === 'table')!;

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
});
