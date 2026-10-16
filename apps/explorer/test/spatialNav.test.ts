import { describe, it, expect } from 'vitest';
import { nextInDirection } from '../app/utils/spatialNav';
const n = (id: string, x: number, y: number) => ({ id, x, y, width: 100, height: 50 });
const nodes = [n('c', 300, 300), n('r', 600, 310), n('l', 0, 290), n('u', 310, 0), n('d', 290, 600), n('far', 1200, 1200)];
describe('nextInDirection', () => {
  it('picks the nearest in each direction', () => {
    expect(nextInDirection(nodes, 'c', 'right')).toBe('r'); expect(nextInDirection(nodes, 'c', 'left')).toBe('l');
    expect(nextInDirection(nodes, 'c', 'up')).toBe('u'); expect(nextInDirection(nodes, 'c', 'down')).toBe('d');
  });
  it('null when nothing lies that way', () => { expect(nextInDirection(nodes, 'r', 'right')).toBeNull(); });
  it('null for an unknown current id', () => { expect(nextInDirection(nodes, 'nope', 'right')).toBeNull(); });
  it('prefers a node in line over a nearer one off to the side', () => {
    const row = [n('a', 0, 0), n('inline', 400, 0), n('side', 250, 200)];
    expect(nextInDirection(row, 'a', 'right')).toBe('inline');
  });
});
