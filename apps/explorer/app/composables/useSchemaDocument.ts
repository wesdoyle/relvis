import { parseDocument, type SchemaDocument } from '@flowerd/core';
import { ZodError } from 'zod';

export interface LoadError { kind: 'network' | 'invalid' | 'server'; message: string; details?: string[]; hint?: string }

export async function loadDocument(fetchImpl: typeof fetch, mode: 'static' | 'live'): Promise<SchemaDocument> {
  const url = mode === 'live' ? '/api/schema' : './schema.json';
  let res: Response;
  try { res = await fetchImpl(url, { headers: { accept: 'application/json' } }); }
  catch (e) { throw { kind: 'network', message: `Could not load ${url}: ${(e as Error).message}` } satisfies LoadError; }
  if (!res.ok) {
    let body: { message?: string; hint?: string } = {};
    try { body = await res.json(); } catch { /* non-JSON error body */ }
    throw { kind: 'server', message: body.message ?? `${url} returned ${res.status}`, hint: body.hint } satisfies LoadError;
  }
  let json: unknown;
  try { json = await res.json(); } catch (e) { throw { kind: 'invalid', message: `${url} is not valid JSON: ${(e as Error).message}` } satisfies LoadError; }
  try { return parseDocument(json); }
  catch (e) {
    const details = e instanceof ZodError ? e.issues.slice(0, 20).map((i) => `${i.path.join('.')}: ${i.message}`) : [String(e)];
    throw { kind: 'invalid', message: `${url} is not a flowerd schema document`, details } satisfies LoadError;
  }
}

export function useSchemaDocument() {
  const config = useRuntimeConfig();
  const mode = (config.public.mode === 'live' ? 'live' : 'static') as 'static' | 'live';
  const doc = useState<SchemaDocument | null>('schemaDocument', () => null);
  const error = useState<LoadError | null>('schemaError', () => null);
  const loading = useState('schemaLoading', () => false);
  async function reload() {
    loading.value = true; error.value = null;
    try { doc.value = await loadDocument(fetch, mode); }
    catch (e) { error.value = e as LoadError; }
    finally { loading.value = false; }
  }
  if (!doc.value && !loading.value && import.meta.client) void reload();
  return { doc, error, loading, mode, reload };
}
