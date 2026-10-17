import { describe, it, expect } from 'vitest';
import { tableSize, rowCenterY, HEADER_H, ROW_H, FOLD_AFTER } from '../app/utils/geometry';
import { clusterHue } from '../app/utils/palette';

const col = (name: string, type = 'integer') => ({ table: 't', ordinal: 1, name, type, nullable: true, default: null, identity: null, generated: null, comment: null, sequence: null });
const table = { id: 'p.t', schema: 'p', name: 't', kind: 'table' as const, comment: null, rowEstimate: null, sizeBytes: null, partitionOf: null, partitionBound: null, inherits: [] };

describe('tableSize', () => {
  it('height grows by ROW_H per column; zero columns gives the header only (Review Focus 2)', () => {
    expect(tableSize(table, [], { folded: true }).height).toBe(HEADER_H);
    expect(tableSize(table, [col('a'), col('b')], { folded: true }).height).toBe(HEADER_H + 2 * ROW_H);
  });
  it('folds beyond FOLD_AFTER and adds a fold row', () => {
    const cols = Array.from({ length: 30 }, (_, i) => col(`c${i}`));
    const s = tableSize(table, cols, { folded: true });
    expect(s.shownColumns).toHaveLength(FOLD_AFTER); expect(s.foldedCount).toBe(10); expect(s.height).toBe(HEADER_H + (FOLD_AFTER + 1) * ROW_H);
    expect(tableSize(table, cols, { folded: false }).shownColumns).toHaveLength(30);
  });
  it('width follows the longest row within bounds', () => {
    expect(tableSize(table, [col('a')], { folded: true }).width).toBe(190);
    expect(tableSize(table, [col('a_very_long_column_name_indeed_yes', 'timestamp with time zone')], { folded: true }).width).toBeLessThanOrEqual(360);
  });
  it('showSchema widens the box by the "schema." prefix, deterministically', () => {
    const long = { ...table, schema: 'analytics', name: 'campaign_attribution_daily' };
    const plain = tableSize(long, [col('a')], { folded: true });
    const prefixed = tableSize(long, [col('a')], { folded: true, showSchema: true });
    expect(prefixed.width - plain.width).toBe(Math.round('analytics.'.length * 7.4));
    expect(tableSize(long, [col('a')], { folded: true, showSchema: true }).width).toBe(prefixed.width);
    expect(tableSize(long, [col('a')], { folded: true, showSchema: false }).width).toBe(plain.width);
  });
  it('rowCenterY', () => { expect(rowCenterY(0)).toBe(HEADER_H + ROW_H / 2); });
});
describe('clusterHue', () => {
  it('is stable by sorted position and cycles after 12', () => {
    const ids = ['b', 'a', 'c'];
    expect(clusterHue('a', ids)).toBe('var(--c0)'); expect(clusterHue('c', ids)).toBe('var(--c2)');
    expect(clusterHue('m', Array.from({ length: 13 }, (_, i) => String.fromCharCode(97 + i)))).toBe('var(--c0)');
  });
});
