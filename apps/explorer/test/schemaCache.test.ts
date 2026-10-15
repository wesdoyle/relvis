import { describe, it, expect } from 'vitest';
import { getCachedDocument, invalidateCache, sanitizeDbError } from '../server/utils/schemaCache';

describe('schemaCache', () => {
  it('loads once within the TTL and again after it', async () => {
    invalidateCache();
    let calls = 0; let t = 1000;
    const loader = async () => { calls++; return { version: 1 } as never; };
    await getCachedDocument(loader, 5000, () => t); await getCachedDocument(loader, 5000, () => t + 100);
    expect(calls).toBe(1);
    t += 6000; await getCachedDocument(loader, 5000, () => t);
    expect(calls).toBe(2);
  });
  it('invalidate forces a reload', async () => {
    invalidateCache(); let calls = 0;
    const loader = async () => { calls++; return { version: 1 } as never; };
    await getCachedDocument(loader, 5000); invalidateCache(); await getCachedDocument(loader, 5000);
    expect(calls).toBe(2);
  });
  it('sanitizeDbError strips credentials', () => {
    expect(sanitizeDbError(new Error('connect to postgres://u:secret@host:5432/db failed'))).toBe('connect to postgres://***@host:5432/db failed');
  });
  it('sanitizeDbError masks passwords containing @', () => {
    expect(sanitizeDbError(new Error('bad postgres://u:p@ss@host/db'))).toBe('bad postgres://***@host/db');
  });
  it('does not cache a load that was invalidated while in flight', async () => {
    invalidateCache();
    let calls = 0; let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const slow = async () => { calls++; await gate; return { version: 'stale' } as never; };
    const fresh = async () => { calls++; return { version: 'fresh' } as never; };
    const first = getCachedDocument(slow, 5000);
    invalidateCache();
    const second = await getCachedDocument(fresh, 5000);
    expect(second).toEqual({ version: 'fresh' });
    release(); await first;
    expect(await getCachedDocument(fresh, 5000)).toEqual({ version: 'fresh' });
    expect(calls).toBe(2);
  });
  it('does not cache a failed load', async () => {
    invalidateCache(); let calls = 0;
    await expect(getCachedDocument(async () => { calls++; throw new Error('x'); }, 5000)).rejects.toThrow('x');
    await getCachedDocument(async () => { calls++; return { version: 1 } as never; }, 5000);
    expect(calls).toBe(2);
  });
  it('shares one load between concurrent callers', async () => {
    invalidateCache(); let calls = 0;
    const loader = async () => { calls++; return { version: 1 } as never; };
    await Promise.all([getCachedDocument(loader, 5000), getCachedDocument(loader, 5000)]);
    expect(calls).toBe(1);
  });
});
