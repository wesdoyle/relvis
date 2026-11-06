import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDocument } from '../src/index.ts';
import { overviewDraft } from '../src/context/overview.ts';
import { finalize } from '../src/context/budget.ts';
import { renderText } from '../src/context/render.ts';

const load = (n: string) => parseDocument(JSON.parse(readFileSync(new URL(`../fixtures/${n}.json`, import.meta.url), 'utf8')));
const tiny = load('tiny');
const big = load('synthetic-500');
const NOW = '2026-10-20T00:00:00Z';

describe('overview', () => {
  it('lists schemas, clusters with hub and size, hubs, junctions', () => {
    const d = overviewDraft(tiny, {});
    expect(d.sections.map((s) => s.id)).toEqual(['schemas', 'clusters', 'hubs', 'junctions']);
    expect(d.sections[0]!.items[0]!.text).toBe('app: 6 tables, 1 view');
    expect(d.sections[1]!.items[0]!.text).toBe('app (schema app) · top app.users · 7 tables · rows ? · size ?');
    expect(d.sections[1]!.items[0]!.data).toMatchObject({ hub: null, top: 'app.users', rows: null, bytes: null });
    expect(d.sections[3]!.items[0]!.text).toBe('app.memberships: app.users ↔ app.teams');
    expect(d.explorerUrl).toBe('?view=map');
  });

  it('adds a findings summary when the document has findings', () => {
    const d = overviewDraft(big, {});
    const f = d.sections.find((s) => s.id === 'findings')!;
    expect(f.items[0]!.text).toMatch(/^unused-table: \d+ \(high \d+, medium \d+, low \d+\)$/);
  });

  it('ranks clusters by summed importance and shows their strongest edges as detail', () => {
    const d = overviewDraft(big, {});
    const c = d.sections.find((s) => s.id === 'clusters')!;
    expect(c.items[0]!.data!['id']).toBe('core:tenants');
    expect(c.items[0]!.text).toMatch(/^tenants \(schema core\) · hub core\.tenants · /);
    expect(c.items[0]!.data).toMatchObject({ hub: 'core.tenants', top: 'core.tenants' });
    expect(c.items[0]!.detail![0]).toMatch(/^→ .+: \d+ relationships?$/);
    expect(c.items.length).toBe(56);
    const prefixNamed = c.items.find((i) => i.data!['id'] === 'analytics:invoice')!;
    expect(prefixNamed.text).toMatch(/^invoice \(schema analytics\) · top analytics\.invoice_note_7 · /);
    expect(prefixNamed.data).toMatchObject({ hub: null, top: 'analytics.invoice_note_7' });
  });

  it('fits the default budget on 500 tables and says what it left out', () => {
    const a = finalize(overviewDraft(big, {}), big, { now: NOW, budget: 800 });
    expect(a.tokens).toBeLessThanOrEqual(800);
    expect(a.omitted.some((o) => /more clusters/.test(o.what))).toBe(true);
    expect(renderText(a)).toContain('core.tenants: 316 inbound');
  });

  it('keeps its top clusters under budget, dropping junctions first', () => {
    const a = finalize(overviewDraft(big, {}), big, { now: NOW, budget: 800 });
    const c = a.sections.find((s) => s.id === 'clusters')!;
    expect(c.items.length).toBeGreaterThanOrEqual(5);
    expect(c.items[0]!.data!['id']).toBe('core:tenants');
    expect(c.items[0]!.text).toMatch(/~\d+(\.\d)?k rows · size \?/);
    expect(a.sections.find((s) => s.id === 'hubs')!.items.length).toBe(10);
  });
});
