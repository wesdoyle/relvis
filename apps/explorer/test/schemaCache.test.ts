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
});
