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
  it('live mode fetches /api/schema', async () => {
    let url = '';
    const f = (async (u: string) => { url = u; return new Response(JSON.stringify(tiny)); }) as unknown as typeof fetch;
    await loadDocument(f, 'live'); expect(url).toBe('/api/schema');
  });
  it('reports validation errors with details', async () => {
    await expect(loadDocument(fetchWith(200, { version: 2 }), 'static')).rejects.toMatchObject({ kind: 'invalid' });
  });
  it('reports server errors with the sanitized message from the API', async () => {
    await expect(loadDocument(fetchWith(500, { message: 'password authentication failed', hint: 'check DATABASE_URL' }), 'live')).rejects.toMatchObject({ kind: 'server', message: 'password authentication failed', hint: 'check DATABASE_URL' });
  });
  it('reports network failures', async () => {
    const f = (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    await expect(loadDocument(f, 'static')).rejects.toMatchObject({ kind: 'network' });
  });
});
