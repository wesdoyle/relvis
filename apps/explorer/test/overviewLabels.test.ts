import { describe, it, expect } from 'vitest';
import { placeOverviewLabels, quantiseScale, estimateWidth, type LabelInput } from '../app/utils/overviewLabels';

const box = (l: { px: number; schema: string | null; name: string }, c: LabelInput, k: number) => {
  const w = Math.max(estimateWidth(l.name, l.px), l.schema ? estimateWidth(l.schema, l.px * 0.85) : 0), h = l.px * (l.schema ? 2.1 : 1.2);
  const cx = (c.x + c.width / 2) * k, cy = (c.y + c.height / 2) * k;
  return { x0: cx - w / 2, x1: cx + w / 2, y0: cy - h / 2, y1: cy + h / 2 };
};
const overlap = (a: ReturnType<typeof box>, b: ReturnType<typeof box>) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

describe('placeOverviewLabels', () => {
  // A row of small clusters 48 world units apart (CLUSTER_GAP), as at the bottom of a 300-table map, seen at k = 0.2.
  const row: LabelInput[] = ['customer_preferences', 'ledger', 'staff', 'shipping_address', 'subscriptions', 'refund', 'inventory_reconciliations', 'integration']
    .map((name, i) => ({ id: `c${i}`, x: i * (182 + 48), y: 0, width: 182, height: 78, name, schema: 'public', priority: 3 + (i % 3) }));
  const k = 0.2;
  it('gives every cluster a visible label, and no two labels overlap', () => {
    const labels = placeOverviewLabels(row, k);
    expect(labels).toHaveLength(row.length);
    for (const l of labels) expect(l.name.length).toBeGreaterThanOrEqual(5);
    const boxes = labels.map((l, i) => box(l, row[i]!, k));
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlap(boxes[i]!, boxes[j]!), `${labels[i]!.name} / ${labels[j]!.name}`).toBe(false);
  });
  it('neighbours share the room between them: the larger keeps its size and schema line, the smaller keeps a readable name', () => {
    const pair: LabelInput[] = [
      { id: 'big', x: 0, y: 0, width: 420, height: 120, name: 'inventory_reconciliations', schema: 'logistics', priority: 10 },
      { id: 'small', x: 468, y: 0, width: 120, height: 60, name: 'integration_settings', schema: 'logistics', priority: 2 },
    ];
    const [big, small] = placeOverviewLabels(pair, 0.25);
    // The larger label keeps its size and schema line; it gives up only the room the smaller one needs at minimum.
    expect(big).toMatchObject({ px: 13, schema: 'logistics' });
    expect(big!.name.length).toBeGreaterThan(small!.name.length);
    expect(overlap(box(big!, pair[0]!, 0.25), box(small!, pair[1]!, 0.25))).toBe(false);
    expect(small!.name.startsWith('int')).toBe(true);
    expect(small!.name.length).toBeGreaterThan(5); // more than a bare ellipsis
  });
  it('leaves roomy labels whole', () => {
    const apart: LabelInput[] = [
      { id: 'a', x: 0, y: 0, width: 300, height: 100, name: 'customer', schema: 'billing', priority: 5 },
      { id: 'b', x: 2000, y: 0, width: 300, height: 100, name: 'warehouse', schema: 'billing', priority: 5 },
    ];
    expect(placeOverviewLabels(apart, 0.3)).toEqual([{ id: 'a', px: 13, schema: 'billing', name: 'customer' }, { id: 'b', px: 13, schema: 'billing', name: 'warehouse' }]);
  });
  it('keeps a label even when nothing clears the collision (smallest variant, fitted to its own cluster)', () => {
    const stack: LabelInput[] = [0, 1, 2].map((i) => ({ id: `s${i}`, x: 0, y: i * 10, width: 60, height: 8, name: `cluster_number_${i}`, schema: null, priority: 3 - i }));
    const labels = placeOverviewLabels(stack, 0.2);
    for (const l of labels) expect(l.name.length).toBeGreaterThan(0);
  });
  it('quantises the scale to 2% steps', () => {
    expect(quantiseScale(0.2)).toBe(quantiseScale(0.2015));
    expect(quantiseScale(0.2)).not.toBe(quantiseScale(0.21));
    expect(Math.abs(quantiseScale(0.3) / 0.3 - 1)).toBeLessThanOrEqual(0.01);
  });
});
