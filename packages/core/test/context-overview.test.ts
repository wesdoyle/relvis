import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildDocumentFromCatalog, emptyAnalysis, parseDocument, partitionRoots, type SchemaDocument } from '../src/index.ts';
import { overviewDraft } from '../src/context/overview.ts';
import { coverageLine } from '../src/findings/format.ts';
import { finalize } from '../src/context/budget.ts';
import { renderMarkdown, renderText } from '../src/context/render.ts';
import type { ContextAnswer, Draft, Item, Section } from '../src/context/types.ts';
import { makeCatalog } from './helpers/catalog.ts';

const load = (n: string) => parseDocument(JSON.parse(readFileSync(new URL(`../fixtures/${n}.json`, import.meta.url), 'utf8')));
const tiny = load('tiny');
const pagila = load('pagila');
const big = load('synthetic-500');
const NOW = '2026-10-20T00:00:00Z';

const section = (d: Draft | ContextAnswer, id: string): Section => d.sections.find((s) => s.id === id)!;
const cluster = (d: Draft | ContextAnswer, id: string): Item => section(d, 'clusters').items.find((i) => i.data!['id'] === id)!;
const at = (doc: SchemaDocument, budget: number) => finalize(overviewDraft(doc, {}), doc, { now: NOW, budget });
/** The per-rule items of a findings section, after the coverage line. */
const rules = (s: Section): Item[] => s.items.filter((i) => !i.data!['coverage']);

/** Pagila with usage numbers on the payment partitions and none on their root, as a live extraction leaves them. */
function pagilaWithPartitionSizes(): SchemaDocument {
  const doc = structuredClone(pagila);
  for (const t of doc.catalog.tables) {
    if (t.partitionOf === 'public.payment') { t.rowEstimate = 100; t.sizeBytes = 8192; }
    if (t.id === 'public.payment') { t.rowEstimate = null; t.sizeBytes = 0; }
  }
  return doc;
}

describe('overview', () => {
  it('lists schemas, clusters with their lead table and size, hubs, junctions', () => {
    const d = overviewDraft(tiny, {});
    expect(d.sections.map((s) => s.id)).toEqual(['schemas', 'clusters', 'hubs', 'junctions']);
    expect(d.sections[0]!.items[0]!.text).toBe('app: 6 tables, 1 view');
    // Unknown rows and size are left off the line, and are null in the data.
    expect(d.sections[1]!.items[0]!.text).toBe('app · top app.users · 6 tables, 1 view');
    expect(d.sections[1]!.items[0]!.data).toEqual({ id: 'app', hub: null, top: 'app.users', tables: 6, views: 1, rows: null, bytes: null });
    expect(d.sections[3]!.items[0]!.text).toBe('app.memberships: app.users ↔ app.teams');
    expect(d.explorerUrl).toBe('?view=map');
    expect(d.fullQuery).toBe('verdant context overview');
  });

  it('adds a findings summary when the document has findings, with the statistics coverage line first', () => {
    const f = section(overviewDraft(big, {}), 'findings');
    expect(f.title).toBe('Cleanup findings (112)');
    expect(f.min).toBe(1);
    expect(f.items[0]).toEqual({ text: coverageLine(big), data: { coverage: true } });
    expect(f.items[1]!.text).toMatch(/^unused-table: \d+ \(high \d+, medium \d+, low \d+\)$/);
    expect(f.items[1]!.data).toEqual({ rule: 'unused-table', total: 57, high: 57, medium: 0, low: 0, confidence: { high: 57, medium: 0, low: 0 } });
    expect(rules(f).reduce((n, i) => n + (i.data!['total'] as number), 0)).toBe(112);
  });

  it('adds a confidence breakdown to a rule line only when some finding is below high confidence', () => {
    const f = section(overviewDraft(big, {}), 'findings');
    // Synthetic's one orphan is medium confidence; its unused tables are all high.
    const orphan = rules(f).find((i) => i.data!['rule'] === 'orphan-table')!;
    expect(orphan.text).toBe('orphan-table: 1 (high 0, medium 0, low 1; confidence medium 1)');
    expect(orphan.data!['confidence']).toEqual({ high: 0, medium: 1, low: 0 });
    expect(rules(f).find((i) => i.data!['rule'] === 'unused-table')!.text).toBe('unused-table: 57 (high 57, medium 0, low 0)');

    const doc = structuredClone(big);
    const unused = doc.analysis.findings.filter((x) => x.rule === 'unused-table');
    unused[0]!.confidence = 'low';
    unused[1]!.confidence = 'medium';
    unused[2]!.confidence = 'medium';
    const mixed = rules(section(overviewDraft(doc, {}), 'findings')).find((i) => i.data!['rule'] === 'unused-table')!;
    expect(mixed.text).toBe('unused-table: 57 (high 57, medium 0, low 0; confidence medium 2, low 1)');
    expect(mixed.data!['confidence']).toEqual({ high: 54, medium: 2, low: 1 });
  });

  it('says there are no usage statistics when the document has none', () => {
    const doc = structuredClone(pagila);
    delete doc.stats;
    const f = section(overviewDraft(doc, {}), 'findings');
    expect(f.items[0]!.text).toBe('No usage statistics in this document — structure-only findings shown');
  });

  it('lists a rule the display order does not know after the known ones, by name', () => {
    const doc = structuredClone(big);
    doc.analysis.findings[0]!.rule = 'zz-later-rule' as never;
    doc.analysis.findings[1]!.rule = 'aa-later-rule' as never;
    const f = section(overviewDraft(doc, {}), 'findings');
    expect(rules(f).map((i) => i.data!['rule'])).toEqual(['unused-table', 'write-only-table', 'static-table', 'orphan-table', 'aa-later-rule', 'zz-later-rule']);
    expect(rules(f).reduce((n, i) => n + (i.data!['total'] as number), 0)).toBe(112);
  });

  it('ranks clusters by summed importance and names the hub only where analysis has one', () => {
    const d = overviewDraft(big, {});
    const c = section(d, 'clusters');
    expect(c.items.length).toBe(56);
    expect(c.title).toBe('Clusters (56, by importance)');
    expect(c.items[0]!.text).toBe('tenants [core:tenants] · hub core.tenants · 14 tables · ~164k rows');
    expect(c.items[0]!.data).toMatchObject({ id: 'core:tenants', hub: 'core.tenants', top: 'core.tenants', tables: 14, views: 0, bytes: null });
    const prefixNamed = cluster(d, 'analytics:invoice');
    expect(prefixNamed.text).toMatch(/^invoice \[analytics:invoice\] · top analytics\.invoice_note_7 · /);
    expect(prefixNamed.data).toMatchObject({ hub: null, top: 'analytics.invoice_note_7' });
  });

  it('shows at most three edges per cluster, strongest first', () => {
    const d = overviewDraft(big, {});
    const touching = big.analysis.clusterEdges.filter((e) => e.from === 'core:tenants' || e.to === 'core:tenants');
    expect(touching.length).toBeGreaterThan(3);
    const detail = cluster(d, 'core:tenants').detail!;
    expect(detail).toHaveLength(3);
    expect(detail[0]).toMatch(/^→ .+: \d+ relationships?$/);
    expect(detail[0]).toContain(`: ${Math.max(...touching.map((e) => e.count))} relationships`);
    for (const item of section(d, 'clusters').items) {
      const counts = (item.detail ?? []).map((l) => Number(/: (\d+) relationships?$/.exec(l)![1]));
      expect(counts.length).toBeLessThanOrEqual(3);
      expect(counts).toEqual([...counts].sort((a, b) => b - a));
    }
  });

  it('breaks edge ties on from, then to, not on the two ids run together', () => {
    const doc = structuredClone(tiny);
    // "a" sorts before "aa", but "aa" + "app" sorts before "a" + "app".
    doc.analysis.clusterEdges = [
      { from: 'app', to: 'zy', count: 1, auditCount: 0 },
      { from: 'aa', to: 'app', count: 1, auditCount: 0 },
      { from: 'a', to: 'app', count: 1, auditCount: 0 },
      { from: 'zz', to: 'app', count: 2, auditCount: 0 },
    ];
    expect(overviewDraft(doc, {}).sections[1]!.items[0]!.detail).toEqual(['→ zz: 2 relationships', '→ a: 1 relationship', '→ aa: 1 relationship']);
  });

  describe('partitions', () => {
    it('counts a partitioned table once: pagila is 15 tables and 8 views with 55 partitions folded', () => {
      expect(partitionRoots(pagila.catalog).size).toBe(55);
      const d = overviewDraft(pagila, {});
      expect(d.sections[0]!.items[0]!.text).toBe('public: 15 tables, 8 views');
      expect(section(d, 'clusters').items).toHaveLength(1);
      expect(d.sections[1]!.items[0]!.text).toBe('public · top public.customer · 15 tables, 8 views');
      expect(d.sections[1]!.items[0]!.data).toMatchObject({ tables: 15, views: 8, rows: null, bytes: null });
    });

    it('adds partition rows and bytes to the cluster of their root', () => {
      const doc = pagilaWithPartitionSizes();
      const item = overviewDraft(doc, {}).sections[1]!.items[0]!;
      expect(item.data).toMatchObject({ rows: 55 * 100, bytes: 55 * 8192 });
      expect(item.text).toBe('public · top public.customer · 15 tables, 8 views · ~5.5k rows · 440 KB');

    });

    it('uses the larger of a partitioned root\'s own estimate and the sum over its leaves', () => {
      const doc = pagilaWithPartitionSizes();
      const root = doc.catalog.tables.find((t) => t.id === 'public.payment')!;
      const rows = () => overviewDraft(doc, {}).sections[1]!.items[0]!.data!['rows'];
      // PostgreSQL 13 and older report a partitioned root as 0 rows, not unknown.
      root.rowEstimate = 0;
      expect(rows()).toBe(55 * 100);
      root.rowEstimate = 9000;
      expect(rows()).toBe(9000);
      for (const t of doc.catalog.tables) if (t.partitionOf === 'public.payment') t.rowEstimate = null;
      expect(rows()).toBe(9000);
      root.rowEstimate = null;
      expect(rows()).toBeNull();
    });

    it('does not add a sub-partitioned level\'s estimate to the leaves under it', () => {
      const doc = pagilaWithPartitionSizes();
      const mid = doc.catalog.tables.find((t) => t.id === 'public.payment_p2022_01')!;
      mid.kind = 'partitioned';
      mid.rowEstimate = 5000;
      expect(overviewDraft(doc, {}).sections[1]!.items[0]!.data).toMatchObject({ rows: 54 * 100 });
    });

    it('never leads a cluster with a partition, however important', () => {
      const doc = pagilaWithPartitionSizes();
      doc.analysis.importance['public.payment_p2022_01'] = 999;
      const data = overviewDraft(doc, {}).sections[1]!.items[0]!.data!;
      expect(data['top']).toBe('public.customer');
      expect(partitionRoots(doc.catalog).has(data['top'] as string)).toBe(false);
    });

    it('ranks clusters on their folded members only', () => {
      const doc = structuredClone(big);
      // A partition with a huge importance inside the lowest-ranked cluster must not lift that cluster.
      const last = section(overviewDraft(doc, {}), 'clusters').items.at(-1)!.data!;
      const host = doc.analysis.clusters.find((c) => c.id === last['id'])!;
      doc.catalog.tables.push({ ...doc.catalog.tables.find((t) => t.id === last['top'])!, id: 'core.heavy_p1', schema: 'core', name: 'heavy_p1', kind: 'partition', partitionOf: last['top'] as string });
      host.tables.push('core.heavy_p1');
      doc.analysis.importance['core.heavy_p1'] = 1e6;
      const ranked = section(overviewDraft(doc, {}), 'clusters').items;
      expect(ranked.at(-1)!.data!['id']).toBe(last['id']);
      expect(ranked[0]!.data!['id']).toBe('core:tenants');
    });

    it('does not list a cluster that folding leaves empty, and keeps its partitions\' data with the root', () => {
      const catalog = makeCatalog({
        tables: { 'app.events': { columns: ['id', 'user_id'], pk: ['id'], kind: 'partitioned' }, 'app.users': { columns: ['id'], pk: ['id'] } },
        fks: [['app.events.user_id', 'app.users.id']],
      });
      for (const n of [1, 2]) catalog.tables.push({ id: `parts.events_p${n}`, schema: 'parts', name: `events_p${n}`, kind: 'partition', comment: null, rowEstimate: 100 * n, sizeBytes: 8192, partitionOf: 'app.events', partitionBound: null, inherits: [] });
      catalog.schemas.push({ name: 'parts', owner: null, comment: null });
      const doc = buildDocumentFromCatalog(catalog);
      expect(doc.analysis.clusters.map((c) => c.id)).toEqual(['app', 'parts']);

      // As analysis leaves it (the partitions clustered with their root), and with the partitions listed under their own schema's cluster.
      const moved = structuredClone(doc);
      moved.analysis.clusters[0]!.tables = ['app.events', 'app.users'];
      moved.analysis.clusters[1]!.tables = ['parts.events_p1', 'parts.events_p2'];
      for (const d of [overviewDraft(doc, {}), overviewDraft(moved, {})]) {
        const c = section(d, 'clusters');
        expect(c.title).toBe('Clusters (1, by importance)');
        expect(c.items.map((i) => i.text)).toEqual(['app · top app.events · 2 tables · ~300 rows · 16 KB']);
        expect(d.sections[0]!.items.map((i) => i.text)).toEqual(['app: 2 tables, 0 views', 'parts: 0 tables, 0 views']);
      }
    });
  });

  describe('under budget', () => {
    it('fits the default budget on 500 tables and says what it left out', () => {
      const a = at(big, 800);
      expect(a.tokens).toBeLessThanOrEqual(800);
      expect(a.omitted.some((o) => /more clusters/.test(o.what))).toBe(true);
      expect(renderText(a)).toContain('core.tenants: 316 inbound');
    });

    it('drops junctions before any cluster, and keeps every hub', () => {
      const a = at(big, 800);
      expect(section(a, 'junctions').items).toHaveLength(0);
      expect(a.omitted.map((o) => o.what)).toContain('43 more junction tables');
      expect(renderText(a)).toMatch(/\nOmitted: \d+ more clusters; \d+ detail lines for clusters; 43 more junction tables → verdant context overview --budget 3400\n/);
      expect(section(a, 'clusters').items.length).toBeGreaterThan(5);
      expect(section(a, 'clusters').items[0]!.data!['id']).toBe('core:tenants');
      expect(section(a, 'clusters').items[0]!.text).toBe('tenants [core:tenants] · hub core.tenants · 14 tables · ~164k rows …');
      expect(section(a, 'hubs').items).toHaveLength(10);
    });

    it('keeps the findings summary whole in the minimal form, coverage line first', () => {
      const a = at(big, 1);
      const f = section(a, 'findings');
      expect(f.items[0]!.text).toBe(coverageLine(big));
      expect(f.items).toEqual(section(overviewDraft(big, {}), 'findings').items);
      expect(renderText(a)).toContain(`Cleanup findings (112)\n- ${coverageLine(big)}\n- unused-table: 57 (high 57, medium 0, low 0)\n`);
    });

    it('never goes below five clusters, and an emptied section says how many it lost', () => {
      const a = at(big, 280);
      expect(section(a, 'clusters').items.map((i) => i.data!['id'])).toEqual(section(overviewDraft(big, {}), 'clusters').items.slice(0, 5).map((i) => i.data!['id']));
      expect(a.omitted.map((o) => o.what)).toEqual(['51 more clusters', '14 detail lines for clusters', '10 more hubs', '43 more junction tables']);
      const text = renderText(a);
      expect(text).toContain('\nOmitted: 51 more clusters; 14 detail lines for clusters; 10 more hubs; 43 more junction tables → verdant context overview --budget 3400\n');
      expect(text).toContain('Junction tables (43)\n- (43 omitted)\n');
      expect(text).toContain('Hubs (10)\n- (10 omitted)\n');
      expect(text).not.toContain('(none)');
      expect(renderMarkdown(a)).toContain('## Junction tables (43)\n\n- (43 omitted)\n');
      // The floor is kept even though the minimal form is over this budget.
      expect(a.tokens).toBeGreaterThan(280);
    });

    it('returns a small answer whole rather than spending more text on saying what it cut', () => {
      const full = at(tiny, 800);
      expect(full.tokens).toBe(66);
      expect(at(tiny, 65)).toEqual(full);
      expect(at(tiny, 65).omitted).toEqual([]);
    });

    it('never returns more than the untruncated answer, at any budget', () => {
      const fullTiny = at(tiny, 1e9);
      for (let budget = 1; budget <= fullTiny.tokens; budget++) expect(at(tiny, budget).tokens, `tiny at ${budget}`).toBeLessThanOrEqual(fullTiny.tokens);
      const fullBig = at(big, 1e9);
      for (let budget = 1; budget <= fullBig.tokens; budget += 50) expect(at(big, budget).tokens, `synthetic-500 at ${budget}`).toBeLessThanOrEqual(fullBig.tokens);
    });

    it('reports cluster edges it stripped even when every item is kept', () => {
      const full = at(big, 1e9);
      const cut = at(big, full.tokens - 50);
      expect(cut.sections.map((s) => s.items.length)).toEqual(full.sections.map((s) => s.items.length));
      expect(cut.omitted).toHaveLength(1);
      expect(cut.omitted[0]!.what).toMatch(/^\d+ detail lines for clusters$/);
      const hinted = Number(/ --budget (\d+)$/.exec(cut.omitted[0]!.query)![1]);
      expect(at(big, hinted)).toEqual(full);
    });

    it('names a budget in the footer that returns the whole answer', () => {
      const cut = at(big, 800);
      const hinted = Number(/^verdant context overview --budget (\d+)$/.exec(cut.omitted[0]!.query)![1]);
      expect(new Set(cut.omitted.map((o) => o.query)).size).toBe(1);
      const full = at(big, hinted);
      expect(full.omitted).toEqual([]);
      expect(full.tokens).toBeLessThanOrEqual(hinted);
      expect(full.sections.map((s) => s.items.length)).toEqual(overviewDraft(big, {}).sections.map((s) => s.items.length));
      expect(section(full, 'clusters').items[0]!.detail).toHaveLength(3);
    });
  });

  it('renders an empty document with every section saying (none)', () => {
    const empty: SchemaDocument = { ...tiny, catalog: { ...tiny.catalog, schemas: [], tables: [], columns: [], constraints: [], indexes: [], types: [], sequences: [], viewDependencies: [] }, analysis: emptyAnalysis() };
    const a = at(empty, 800);
    expect(a.sections.map((s) => [s.id, s.items.length])).toEqual([['schemas', 0], ['clusters', 0], ['hubs', 0], ['junctions', 0]]);
    expect(a.omitted).toEqual([]);
    expect(renderText(a)).toBe([
      'tiny · extracted 2026-10-16 (dump) · no usage stats', '',
      'Schemas (0)', '- (none)', '',
      'Clusters (0, by importance)', '- (none)', '',
      'Hubs (0)', '- (none)', '',
      'Junction tables (0)', '- (none)', '',
      'Explorer: ?view=map', '',
    ].join('\n'));
  });

  it('does not depend on the order the document lists things in', () => {
    for (const doc of [tiny, pagila, big]) {
      const shuffled = structuredClone(doc);
      shuffled.catalog.tables.reverse();
      shuffled.catalog.schemas.reverse();
      shuffled.analysis.clusters.reverse();
      for (const c of shuffled.analysis.clusters) c.tables.reverse();
      shuffled.analysis.hubs.reverse();
      shuffled.analysis.junctions.reverse();
      shuffled.analysis.clusterEdges.reverse();
      shuffled.analysis.findings.reverse();
      expect(overviewDraft(shuffled, {})).toEqual(overviewDraft(doc, {}));
    }
  });

  it('ranks near-tied clusters the same however their members are listed', () => {
    // 0.1 + 0.2 + 0.3 is 0.6000000000000001 in that order and 0.6 in the reverse, which would tie with cluster "a".
    const doc = structuredClone(tiny);
    doc.analysis.importance = { 'app.users': 0.6, 'app.projects': 0.1, 'app.tasks': 0.2, 'app.teams': 0.3 };
    const clusters = (members: string[]) => [{ id: 'a', schema: 'app', name: 'a', tables: ['app.users'] }, { id: 'b', schema: 'app', name: 'b', tables: members }];
    const order = (members: string[]) => section(overviewDraft({ ...doc, analysis: { ...doc.analysis, clusters: clusters(members) } }, {}), 'clusters').items.map((i) => i.data!['id']);
    expect(order(['app.projects', 'app.tasks', 'app.teams'])).toEqual(['b', 'a']);
    expect(order(['app.teams', 'app.tasks', 'app.projects'])).toEqual(['b', 'a']);
  });
});
