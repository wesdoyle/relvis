// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import { safeStorage } from '../app/utils/storage';
describe('safeStorage', () => {
  it('reads and writes', () => { const s = safeStorage(); expect(s.set('k', 'v')).toBe(true); expect(s.get('k')).toBe('v'); s.remove('k'); expect(s.get('k')).toBeNull(); });
  it('reports unavailable when access throws (Review Focus 2)', () => {
    const spy = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new DOMException('denied', 'SecurityError'); });
    const s = safeStorage(); expect(s.available).toBe(false); expect(s.get('k')).toBeNull(); expect(s.set('k', 'v')).toBe(false); expect(s.keys()).toEqual([]); spy.mockRestore();
  });
  it('set returns false on quota errors', () => {
    const spy = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    expect(safeStorage().set('k', 'v')).toBe(false); spy.mockRestore();
  });
});
