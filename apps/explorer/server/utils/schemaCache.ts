import type { SchemaDocument } from '@flowerd/core';
let cached: { doc: SchemaDocument; at: number } | null = null;
let inflight: Promise<SchemaDocument> | null = null;

export async function getCachedDocument(loader: () => Promise<SchemaDocument>, ttlMs: number, now: () => number = Date.now): Promise<SchemaDocument> {
  if (cached && now() - cached.at < ttlMs) return cached.doc;
  if (!inflight) inflight = loader().then((doc) => { cached = { doc, at: now() }; return doc; }).finally(() => { inflight = null; });
  return inflight;
}
export function invalidateCache(): void { cached = null; }
export function sanitizeDbError(e: unknown): string { return String((e as Error)?.message ?? e).replace(/:\/\/[^@\s]+@/g, '://***@'); }
