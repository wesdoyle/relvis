// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import ClusterTile from '../app/components/ClusterTile.vue';

const tile = { id: 'app.users', name: 'users', kind: 'table' as const, partitions: 0, x: 10, y: 20, importance: 1 };
const base = { tile, lod: 'full', hue: 'var(--c0)', selected: false, hub: false, junction: false };
const mountSvg = (props: Record<string, unknown>) => mount({ components: { ClusterTile }, template: '<svg><ClusterTile v-bind="p" /></svg>', setup: () => ({ p: props }) });

describe('ClusterTile cleanup styling', () => {
  it('a strong candidate is shaded at the top band, ghosted, and badged', () => {
    const w = mountSvg({ ...base, cleanup: { band: 4, ghost: true, noStats: false } });
    const root = w.find('g.tile');
    expect(root.classes()).toEqual(expect.arrayContaining(['band-4', 'ghost']));
    expect(root.classes()).not.toContain('no-stats');
    const badge = w.find('[data-badge="ghost"]');
    expect(badge.exists()).toBe(true);
    expect(badge.find('title').text()).toBe('Cleanup candidate');
  });
  it('the ghost badge is drawn at the blocks level too, and the cluster tint gives way to the band', () => {
    const w = mountSvg({ ...base, lod: 'blocks', cleanup: { band: 4, ghost: true, noStats: false } });
    expect(w.find('[data-badge="ghost"]').exists()).toBe(true);
    expect(w.find('rect.fill').exists()).toBe(false);
  });
  it('a table without statistics is hatched, not drawn as clean', () => {
    const w = mountSvg({ ...base, cleanup: { band: 0, ghost: false, noStats: true } });
    expect(w.find('g.tile').classes()).toContain('no-stats');
    expect(w.find('rect.body').attributes('style')).toContain('url(#no-stats-hatch)');
    expect(w.find('g.tile').attributes('aria-label')).toContain('no usage statistics');
  });
  it('a ghosted view uses a dotted outline, unlike the dashed outline of a plain view', () => {
    const view = { ...tile, kind: 'view' as const };
    const plain = mountSvg({ ...base, tile: view, cleanup: { band: 0, ghost: false, noStats: false } });
    expect(plain.find('g.tile').classes()).toContain('view');
    expect(plain.find('rect.body').attributes('style') ?? '').not.toContain('stroke-dasharray');
    const ghost = mountSvg({ ...base, tile: view, cleanup: { band: 4, ghost: true, noStats: false } });
    expect(ghost.find('g.tile').classes()).toEqual(expect.arrayContaining(['view', 'ghost']));
    expect(ghost.find('rect.body').attributes('style')).toMatch(/stroke-dasharray: 1(px)? 3(px)?/);
    expect(ghost.find('[data-badge="ghost"]').exists()).toBe(true);
  });
  it('without the cleanup prop none of the cleanup classes or badges exist', () => {
    const w = mountSvg(base);
    const cls = w.find('g.tile').classes();
    for (const c of ['band-0', 'band-1', 'band-2', 'band-3', 'band-4', 'ghost', 'no-stats']) expect(cls).not.toContain(c);
    expect(w.find('[data-badge="ghost"]').exists()).toBe(false);
    expect(w.find('rect.body').attributes('style') ?? '').not.toContain('hatch');
    expect(w.find('rect.fill').exists()).toBe(false); // full LOD has no tint rect either way
  });
});
