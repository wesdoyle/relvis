import { describe, it, expect } from 'vitest';
import { statsWindow } from '../src/findings/window.ts';

const base = { collectedAt: '2026-10-16T00:00:00Z', inRecovery: false, serverVersionNum: 160000 };
describe('statsWindow', () => {
  it('uses statsReset when present', () => {
    expect(statsWindow({ ...base, statsReset: '2026-03-18T00:00:00Z', serverStartedAt: '2026-09-01T00:00:00Z' })).toEqual({ start: '2026-03-18T00:00:00Z', days: 212, lowerBound: false });
  });
  it('falls back to server start as a lower bound on PG15+', () => {
    expect(statsWindow({ ...base, statsReset: null, serverStartedAt: '2026-10-01T00:00:00Z' })).toEqual({ start: '2026-10-01T00:00:00Z', days: 15, lowerBound: true });
  });
  it('server start is exact before PG15', () => {
    expect(statsWindow({ ...base, serverVersionNum: 140010, statsReset: null, serverStartedAt: '2026-10-01T00:00:00Z' }).lowerBound).toBe(false);
  });
  it('unknown start gives null days', () => {
    expect(statsWindow({ ...base, statsReset: null, serverStartedAt: null })).toEqual({ start: null, days: null, lowerBound: false });
  });
  it('before PG15 the window starts at the later of statsReset and server start (a restart clears counters)', () => {
    expect(statsWindow({ ...base, serverVersionNum: 140010, statsReset: '2026-03-18T00:00:00Z', serverStartedAt: '2026-09-01T00:00:00Z' })).toEqual({ start: '2026-09-01T00:00:00Z', days: 45, lowerBound: false });
    expect(statsWindow({ ...base, serverVersionNum: 140010, statsReset: '2026-09-10T00:00:00Z', serverStartedAt: '2026-09-01T00:00:00Z' }).start).toBe('2026-09-10T00:00:00Z');
  });
  it('from PG15 a reset older than server start is still the start (counters survive clean restarts)', () => {
    expect(statsWindow({ ...base, statsReset: '2026-03-18T00:00:00Z', serverStartedAt: '2026-09-01T00:00:00Z' }).start).toBe('2026-03-18T00:00:00Z');
  });
});
