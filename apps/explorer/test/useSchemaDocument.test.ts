import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { loadDocument } from '../app/composables/useSchemaDocument';

const tiny = JSON.parse(readFileSync(new URL('../../../packages/core/fixtures/tiny.json', import.meta.url), 'utf8'));
const fetchWith = (status: number, body: unknown) => (async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('loadDocument', () => {
  it('static mode fetches ./schema.json and validates', async () => {
    let url = '';
    const f = (async (u: string) => { url = u; return new Response(JSON.stringify(tiny)); }) as unknown as typeof fetch;
    const doc = await loadDocument(f, 'static');
    expect(url).toBe('./schema.json'); expect(doc.catalog.tables).toHaveLength(7);
  });
  it('static mode uses the embedded schema.js global without fetching (file:// pages cannot fetch)', async () => {
    let called = false;
    const f = (async () => { called = true; return new Response('{}'); }) as unknown as typeof fetch;
    const doc = await loadDocument(f, 'static', tiny);
    expect(called).toBe(false); expect(doc.catalog.tables).toHaveLength(7);
  });
  it('validates the embedded schema like a fetched one', async () => {
    await expect(loadDocument(fetchWith(200, tiny), 'static', { version: 2 })).rejects.toMatchObject({ kind: 'invalid', message: 'schema.js is not a verdant schema document' });
  });
  it('live mode ignores an embedded schema', async () => {
    let url = '';
    const f = (async (u: string) => { url = u; return new Response(JSON.stringify(tiny)); }) as unknown as typeof fetch;
    await loadDocument(f, 'live', { version: 2 }); expect(url).toBe('/api/schema');
  });
  it('live mode fetches /api/schema', async () => {
    let url = '';
    const f = (async (u: string) => { url = u; return new Response(JSON.stringify(tiny)); }) as unknown as typeof fetch;
    await loadDocument(f, 'live'); expect(url).toBe('/api/schema');
  });
  it('reports validation errors with details', async () => {
    const err = await loadDocument(fetchWith(200, { version: 2 }), 'static').catch((e) => e);
    expect(err).toMatchObject({ kind: 'invalid' });
    expect(Array.isArray(err.details)).toBe(true); expect(err.details.length).toBeGreaterThan(0);
  });
  it('reports server errors with the sanitized message from the API', async () => {
    await expect(loadDocument(fetchWith(500, { message: 'password authentication failed', hint: 'check DATABASE_URL' }), 'live')).rejects.toMatchObject({ kind: 'server', message: 'password authentication failed', hint: 'check DATABASE_URL' });
  });
  it('reads the hint from the nested Nitro error shape', async () => {
    await expect(loadDocument(fetchWith(500, { message: 'boom', data: { hint: 'nested hint' } }), 'live')).rejects.toMatchObject({ kind: 'server', message: 'boom', hint: 'nested hint' });
  });
  it('carries the host and database from the error data (spec 11)', async () => {
    await expect(loadDocument(fetchWith(500, { message: 'boom', data: { hint: 'h', host: 'db.example.com:5433', database: 'sales' } }), 'live'))
      .rejects.toMatchObject({ kind: 'server', host: 'db.example.com:5433', database: 'sales' });
    const err = await loadDocument(fetchWith(500, { message: 'boom', data: { host: null, database: null } }), 'live').catch((e) => e);
    expect(err.host).toBeUndefined(); expect(err.database).toBeUndefined();
  });
  it('treats a null JSON error body as empty', async () => {
    await expect(loadDocument(fetchWith(500, 'null'), 'live')).rejects.toMatchObject({ kind: 'server', message: '/api/schema returned 500' });
  });
  it('gives a hint when static schema.json is missing', async () => {
    await expect(loadDocument(fetchWith(404, 'not found'), 'static')).rejects.toMatchObject({ kind: 'server', hint: 'schema.json was not found next to index.html. Generate it with `verdant extract` and rebuild.' });
  });
  it('a static 404 whose body carries a hint keeps that hint', async () => {
    await expect(loadDocument(fetchWith(404, { message: 'nope', hint: 'body hint' }), 'static')).rejects.toMatchObject({ kind: 'server', hint: 'body hint' });
  });
  it('reports network failures', async () => {
    const f = (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    await expect(loadDocument(f, 'static')).rejects.toMatchObject({ kind: 'network' });
  });
});
