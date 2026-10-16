// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument } from '@flowerd/core/browser';
import PathPanel from '../app/components/PathPanel.vue';
import TableLink from '../app/components/TableLink.vue';
import { computePaths } from '../app/composables/usePathQuery';

const load = (f: string) => parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), `../../packages/core/fixtures/${f}`), 'utf8')));
const tiny = load('tiny.json'); const pagila = load('pagila.json');
const known = new Set(tiny.catalog.tables.map((t) => t.id));
const mountPanel = (props: Record<string, unknown>) => mount(PathPanel, { props: { pi: 0, audit: true, known, ...props }, global: { components: { TableLink } } });

describe('PathPanel', () => {
  it('lists the paths with hop counts and the chosen path\'s column hops', () => {
    const r = computePaths(tiny, ['app.users', 'app.projects'], 0, true);
    const w = mountPanel({ endpoints: r.endpoints, paths: r.paths });
    expect(w.findAll('.route')).toHaveLength(r.paths.length);
    expect(w.find('.route').attributes('aria-pressed')).toBe('true');
    expect(w.find('.hops').text()).toContain('→');
  });
  it('marks hidden tables in the chain', () => {
    const r = computePaths(tiny, ['app.users', 'app.teams'], 0, false);
    const w = mountPanel({ endpoints: r.endpoints, paths: r.paths, audit: false, hidden: new Set(['app.memberships']) });
    expect(w.find('.chain').text()).toBe('users → memberships (hidden) → teams');
  });
  it('says when both tables are partitions of the same table', () => {
    const r = computePaths(pagila, ['public.payment_p2022_01', 'public.payment_p2022_02'], 0, true);
    const w = mountPanel({ endpoints: r.endpoints, paths: r.paths, samePartition: r.samePartition, picked: ['public.payment_p2022_01', 'public.payment_p2022_02'] });
    expect(w.find('.ends').text()).toBe('payment_p2022_01 → payment_p2022_02');
    expect(w.text()).toContain('Both tables are partitions of the same table.');
    expect(w.text()).not.toContain('No foreign-key path');
    expect(w.findAll('button').map((b) => b.text())).toEqual(['Clear path']);
  });
  it('offers to turn audit edges on when no path exists without them', async () => {
    const w = mountPanel({ endpoints: ['app.users', 'app.profiles'], paths: [], audit: false });
    expect(w.text()).toContain('No foreign-key path without audit edges');
    await w.findAll('button').find((b) => b.text() === 'Turn audit edges on')!.trigger('click');
    expect(w.emitted('enableAudit')).toHaveLength(1);
  });
});
