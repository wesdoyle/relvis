import { maskCredentials, type SchemaDocument } from '@flowerd/core';
let cached: { doc: SchemaDocument; at: number } | null = null;
let inflight: Promise<SchemaDocument> | null = null;
let generation = 0;

export async function getCachedDocument(loader: () => Promise<SchemaDocument>, ttlMs: number, now: () => number = Date.now): Promise<SchemaDocument> {
  if (cached && now() - cached.at < ttlMs) return cached.doc;
  if (!inflight) {
    const gen = generation;
    const p: Promise<SchemaDocument> = loader().then((doc) => {
      if (gen === generation) cached = { doc, at: now() };
      return doc;
    }).finally(() => { if (inflight === p) inflight = null; });
    inflight = p;
  }
  return inflight;
}
export function invalidateCache(): void { generation++; cached = null; inflight = null; }
export function sanitizeDbError(e: unknown): string { return maskCredentials(String((e as Error)?.message ?? e)); }
