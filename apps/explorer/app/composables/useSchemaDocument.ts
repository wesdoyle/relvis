import { parseDocument, type SchemaDocument } from '@verdant/core/browser';

/** `host`/`database`: the live-mode connection target, when the server could read it (never credentials). */
export interface LoadError { kind: 'network' | 'invalid' | 'server'; message: string; details?: string[]; hint?: string; host?: string; database?: string }

const isZodError = (e: unknown): e is { issues: { path: (string | number)[]; message: string }[] } =>
  !!e && typeof e === 'object' && (e as { name?: string }).name === 'ZodError' && Array.isArray((e as { issues?: unknown }).issues);

declare global { interface Window { __VERDANT_SCHEMA__?: unknown } }

function validate(json: unknown, source: string): SchemaDocument {
  try { return parseDocument(json); }
  catch (e) {
    const details = isZodError(e) ? e.issues.slice(0, 20).map((i) => `${i.path.join('.')}: ${i.message}`) : [String(e)];
    throw { kind: 'invalid', message: `${source} is not a verdant schema document`, details } satisfies LoadError;
  }
}

/**
 * `embedded`: the document `verdant build` writes into schema.js (`window.__VERDANT_SCHEMA__`). Static pages opened from
 * disk cannot fetch ./schema.json, so the embedded copy is used when present; live mode always fetches.
 */
export async function loadDocument(fetchImpl: typeof fetch, mode: 'static' | 'live', embedded?: unknown): Promise<SchemaDocument> {
  if (mode === 'static' && embedded !== undefined) return validate(embedded, 'schema.js');
  const url = mode === 'live' ? '/api/schema' : './schema.json';
  let res: Response;
  try { res = await fetchImpl(url, { headers: { accept: 'application/json' } }); }
  catch (e) { throw { kind: 'network', message: `Could not load ${url}: ${(e as Error).message}` } satisfies LoadError; }
  if (!res.ok) {
    let raw: unknown = {};
    try { raw = await res.json(); } catch { /* non-JSON error body */ }
    const body = (raw && typeof raw === 'object' ? raw : {}) as { message?: unknown; hint?: unknown; data?: { hint?: unknown; host?: unknown; database?: unknown } | null };
    const hint = body.hint ?? body.data?.hint;
    const err: LoadError = { kind: 'server', message: body.message != null ? String(body.message) : `${url} returned ${res.status}` };
    if (hint != null) err.hint = String(hint);
    else if (mode === 'static' && res.status === 404) err.hint = 'schema.json was not found next to index.html. Generate it with `verdant extract` and rebuild.';
    if (body.data?.host != null) err.host = String(body.data.host);
    if (body.data?.database != null) err.database = String(body.data.database);
    throw err;
  }
  let json: unknown;
  try { json = await res.json(); } catch (e) { throw { kind: 'invalid', message: `${url} is not valid JSON: ${(e as Error).message}` } satisfies LoadError; }
  return validate(json, url);
}

export function useSchemaDocument() {
  const config = useRuntimeConfig();
  const mode = (config.public.mode === 'live' ? 'live' : 'static') as 'static' | 'live';
  const doc = useState<SchemaDocument | null>('schemaDocument', () => null);
  const error = useState<LoadError | null>('schemaError', () => null);
  const loading = useState('schemaLoading', () => false);
  async function reload() {
    loading.value = true; error.value = null;
    try { doc.value = await loadDocument(fetch, mode, window.__VERDANT_SCHEMA__); }
    catch (e) { error.value = e as LoadError; }
    finally { loading.value = false; }
  }
  if (!doc.value && !loading.value && import.meta.client) void reload();
  return { doc, error, loading, mode, reload };
}
