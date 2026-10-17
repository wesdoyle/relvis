// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import EdgePath from '../app/components/EdgePath.vue';

const edge = (kind: 'fk' | 'view', audit: boolean) => ({ id: 'e', points: [{ x: 0, y: 0 }, { x: 40, y: 0 }], meta: { kind, from: 'a', to: 'b', selfLoop: false, rel: kind === 'fk' ? { id: 'r', from: 'a', fromColumns: ['x'], to: 'b', toColumns: ['id'], fromCardinality: 'many' as const, fromOptional: false, audit } : undefined } });
const mountEdge = (e: ReturnType<typeof edge>) => mount({ components: { EdgePath }, template: '<svg><EdgePath :edge="e" lod="full" :highlighted="false" :dimmed="false" /></svg>', setup: () => ({ e }) });

describe('EdgePath', () => {
  it('audit FK edges are muted, not dashed; view edges are dashed', () => {
    const a = mountEdge(edge('fk', true)).find('.edge');
    expect(a.classes()).toContain('audit'); expect(a.classes()).not.toContain('dashed');
    expect(mountEdge(edge('view', false)).find('.edge').classes()).toContain('dashed');
  });
});
