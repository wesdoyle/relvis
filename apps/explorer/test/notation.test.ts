import { describe, it, expect } from 'vitest';
import { endMarks, markPath, edgeD, segmentDir } from '../app/utils/notation';

const rel = (over: Partial<{ fromCardinality: 'one' | 'many'; fromOptional: boolean }>) => ({ kind: 'fk' as const, from: 'a', to: 'b', selfLoop: false, rel: { id: 'r', from: 'a', fromColumns: ['x'], to: 'b', toColumns: ['id'], fromCardinality: 'many' as const, fromOptional: false, audit: false, ...over } });

describe('endMarks', () => {
  it('many-to-one mandatory: crow+bar at the referencing end, bar at the referenced end', () => {
    expect(endMarks(rel({}))).toEqual({ atFrom: 'crow-mandatory', atTo: 'bar' });
  });
  it('optional: crow+circle', () => { expect(endMarks(rel({ fromOptional: true })).atFrom).toBe('crow-optional'); });
  it('one-to-one: bar both ends, optional gets bar+circle', () => {
    expect(endMarks(rel({ fromCardinality: 'one' }))).toEqual({ atFrom: 'bar', atTo: 'bar' });
    expect(endMarks(rel({ fromCardinality: 'one', fromOptional: true })).atFrom).toBe('bar-optional');
  });
  it('junction: crow both ends; view: none; partition/inherit: triangle at parent', () => {
    expect(endMarks({ kind: 'junction', from: 'a', to: 'b', selfLoop: false })).toEqual({ atFrom: 'crow', atTo: 'crow' });
    expect(endMarks({ kind: 'view', from: 'a', to: 'b', selfLoop: false })).toEqual({ atFrom: 'none', atTo: 'none' });
    expect(endMarks({ kind: 'partition', from: 'child', to: 'parent', selfLoop: false })).toEqual({ atFrom: 'none', atTo: 'triangle' });
  });
});
describe('paths', () => {
  it('segmentDir', () => { expect(segmentDir({ x: 0, y: 0 }, { x: 5, y: 0 })).toBe('E'); expect(segmentDir({ x: 0, y: 0 }, { x: 0, y: -5 })).toBe('N'); });
  it('edgeD produces a path starting with M and containing the last point', () => {
    const d = edgeD([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 40 }]);
    expect(d.startsWith('M0 0')).toBe(true); expect(d).toContain('50 40');
  });
  it('markPath returns non-empty paths for every mark and direction', () => {
    for (const m of ['crow', 'crow-optional', 'crow-mandatory', 'bar', 'bar-optional', 'triangle'] as const) for (const d of ['E', 'W', 'N', 'S'] as const) expect(markPath(m, d).length).toBeGreaterThan(5);
    expect(markPath('none', 'E')).toBe('');
  });
});
