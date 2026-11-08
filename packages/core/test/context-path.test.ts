import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildDocumentFromCatalog, extractDump, parseDocument, shortestPaths, type SchemaDocument } from '../src/index.ts';
import { pathDraft } from '../src/context/path.ts';
import { impliedBetween } from '../src/context/implied.ts';
import { finalize, tokensOf } from '../src/context/budget.ts';
import { DEFAULT_BUDGETS } from '../src/context/common.ts';
import { renderText } from '../src/context/render.ts';
import { ContextError, type ContextAnswer, type Draft, type Section } from '../src/context/types.ts';
import { makeCatalog } from './helpers/catalog.ts';

const load = (n: string) => parseDocument(JSON.parse(readFileSync(new URL(`../fixtures/${n}.json`, import.meta.url), 'utf8')));
const tiny = load('tiny');
const pagila = load('pagila');
const big = load('synthetic-500');
const NOW = '2026-10-20T00:00:00Z';
const nearest = () => ['app.users'];

const section = (d: Draft | ContextAnswer, id: string): Section => d.sections.find((s) => s.id === id)!;
const texts = (d: Draft | ContextAnswer, id: string): string[] => section(d, id).items.map((i) => i.text);
const at = (doc: SchemaDocument, from: string, to: string, budget: number) => finalize(pathDraft(doc, from, to, {}, nearest), doc, { now: NOW, budget });

describe('path', () => {
  it('lists the only path with one oriented join line per hop', () => {
    // Through users the walk would take three hops; the two-hop path through teams is the only shortest one.
    const d = pathDraft(tiny, 'app.memberships', 'app.projects', {}, nearest);
    expect(d.kind).toBe('path');
    expect(d.args).toEqual({ from: 'app.memberships', to: 'app.projects' });
    expect(d.sections.map((s) => s.id)).toEqual(['paths']);
    const paths = section(d, 'paths');
    expect(paths.title).toBe('Join paths from app.memberships to app.projects (shortest first)');
    expect(paths.noun).toBe('alternative paths');
    expect(paths.min).toBe(1);
    expect(paths.items).toEqual([{
      text: 'app.memberships → app.teams → app.projects (2 hops)',
      detail: [
        'memberships.team_id = teams.id · many→one · fk',
        'teams.id = projects.team_id · one→many · fk',
      ],
      data: { tables: ['app.memberships', 'app.teams', 'app.projects'], relationships: ['app.memberships.memberships_team_fk', 'app.projects.projects_team_fk'], hops: 2 },
    }]);
    expect(d.explorerUrl).toBe('?path=app.memberships%2Capp.projects');
    expect(d.fullQuery).toBe('verdant context path app.memberships app.projects');
    expect(d.truncation).toEqual([{ section: 'paths', drop: 'items' }, { section: 'paths', drop: 'detail' }]);
    expect(pathDraft(tiny, 'app.memberships', 'app.projects', { siteUrl: 'https://example.test/schema' }, nearest).explorerUrl).toBe('https://example.test/schema/index.html?path=app.memberships%2Capp.projects');
  });

  it('writes every hop from the table the walk stands on, in both directions', () => {
    const d = pathDraft(tiny, 'app.projects', 'app.memberships', {}, nearest);
    expect(section(d, 'paths').items).toEqual([{
      text: 'app.projects → app.teams → app.memberships (2 hops)',
      detail: [
        'projects.team_id = teams.id · many→one · fk',
        'teams.id = memberships.team_id · one→many · fk',
      ],
      data: { tables: ['app.projects', 'app.teams', 'app.memberships'], relationships: ['app.projects.projects_team_fk', 'app.memberships.memberships_team_fk'], hops: 2 },
    }]);
    // A one-to-one key reads the same either way; an optional key says so in both directions.
    expect(section(pathDraft(tiny, 'app.profiles', 'app.users', {}, nearest), 'paths').items[0]!.detail).toEqual(['profiles.user_id = users.id · one→one · fk']);
    expect(section(pathDraft(tiny, 'app.users', 'app.profiles', {}, nearest), 'paths').items[0]!.detail).toEqual(['users.id = profiles.user_id · one→one · fk']);
    expect(section(pathDraft(tiny, 'app.users', 'app.tasks', {}, nearest), 'paths').items[0]!.detail).toEqual(['users.id = tasks.assignee_id · one→many, optional · fk']);
  });

  it('lists paths through audit keys after the others, in relationship-id order among equals', () => {
    // tasks reaches teams through projects and, by the two audit keys on teams, through users; all are two hops, and
    // the audit routes sort first by relationship id.
    expect(shortestPaths(tiny, 'app.tasks', 'app.teams', { includeAudit: true, max: 10 }).map((p) => p.map((r) => r.id))).toEqual([
      ['app.tasks.tasks_assignee_fk', 'app.teams.teams_created_by_fk'],
      ['app.tasks.tasks_assignee_fk', 'app.teams.teams_owner_fk'],
      ['app.tasks.tasks_project_fk', 'app.projects.projects_team_fk'],
    ]);
    const d = pathDraft(tiny, 'app.tasks', 'app.teams', {}, nearest);
    expect(section(d, 'paths').items.map((i) => i.data!['relationships'])).toEqual([
      ['app.tasks.tasks_project_fk', 'app.projects.projects_team_fk'],
      ['app.tasks.tasks_assignee_fk', 'app.teams.teams_created_by_fk'],
      ['app.tasks.tasks_assignee_fk', 'app.teams.teams_owner_fk'],
    ]);
    expect(texts(d, 'paths')).toEqual(['app.tasks → app.projects → app.teams (2 hops)', 'app.tasks → app.users → app.teams (2 hops)', 'app.tasks → app.users → app.teams (2 hops)']);
    expect(section(d, 'paths').items[0]!.detail).toEqual(['tasks.project_id = projects.id · many→one · fk', 'projects.team_id = teams.id · many→one · fk']);
  });

  it('lists the audit-free routes however many audit routes sort ahead of them', () => {
    // Fourteen two-hop routes from src to dst through audit keys (every column name the default audit patterns match)
    // whose ids sort before the single ordinary one.
    const auditColumns = ['created', 'updated', 'modified', 'deleted', 'approved', 'assigned'].flatMap((w) => [`${w}_by`, `${w}_by_id`]).concat('owner_id', 'author_id');
    const mids = auditColumns.map((_, i) => `app.m${String(i).padStart(2, '0')}`);
    const doc = buildDocumentFromCatalog(makeCatalog({
      tables: {
        'app.src': { columns: ['id', ...auditColumns, 'zone_id'], pk: ['id'] },
        'app.dst': { columns: ['id'], pk: ['id'] },
        ...Object.fromEntries(mids.map((m) => [m, { columns: ['id', 'dst_id'], pk: ['id'] }])),
        'app.zone': { columns: ['id', 'dst_id'], pk: ['id'] },
      },
      fks: [
        ...mids.map((m, i): [string, string, string] => [`app.src.${auditColumns[i]}`, `${m}.id`, `fk_a${String(i).padStart(2, '0')}`]),
        ['app.src.zone_id', 'app.zone.id', 'fk_z'],
        ...mids.map((m): [string, string, string] => [`${m}.dst_id`, 'app.dst.id', 'dst_fk']),
        ['app.zone.dst_id', 'app.dst.id', 'dst_fk'],
      ],
    }));
    const enumerated = shortestPaths(doc, 'app.src', 'app.dst', { includeAudit: true, max: 100 });
    expect(enumerated).toHaveLength(15);
    expect(enumerated.map((p) => p[0]!.audit)).toEqual([...auditColumns.map(() => true), false]);
    const d = pathDraft(doc, 'app.src', 'app.dst', {}, nearest);
    expect(section(d, 'paths').items.map((i) => i.data!['relationships'])).toEqual([
      ['app.src.fk_z', 'app.zone.dst_fk'], ['app.src.fk_a00', 'app.m00.dst_fk'], ['app.src.fk_a01', 'app.m01.dst_fk'],
    ]);
    expect(section(d, 'paths').items[0]!.detail).toEqual(['src.zone_id = zone.id · many→one · fk', 'zone.dst_id = dst.id · many→one · fk']);

    // On the synthetic schema a third of the 113 shortest routes from product_line_21 to files are audit-free, and the
    // first of those is 38th by id; the answer lists them first.
    const all = shortestPaths(big, 'catalog.product_line_21', 'core.files', { includeAudit: true, max: 1000 });
    expect(all).toHaveLength(113);
    expect(all.findIndex((p) => !p.some((r) => r.audit))).toBe(37);
    const synthetic = pathDraft(big, 'catalog.product_line_21', 'core.files', {}, nearest);
    expect(section(synthetic, 'paths').items.map((i) => i.data!['relationships'])).toEqual(all.filter((p) => !p.some((r) => r.audit)).slice(0, 3).map((p) => p.map((r) => r.id)));
    expect(texts(synthetic, 'paths')[0]).toBe('catalog.product_line_21 → core.tenants → analytics.campaign → core.files (3 hops)');
    expect(section(synthetic, 'paths').items[0]!.detail).toEqual([
      'product_line_21.tenant_id = tenants.id · many→one · fk',
      'tenants.id = campaign.tenant_id · one→many · fk',
      'campaign.file_id = files.id · many→one, optional · fk',
    ]);
  });

  it('lists equal-length alternatives in relationship-id order, audit keys marked', () => {
    const d = pathDraft(tiny, 'app.profiles', 'app.teams', {}, nearest);
    const paths = section(d, 'paths');
    expect(paths.min).toBe(1);
    expect(texts(d, 'paths')).toEqual(['app.profiles → app.users → app.teams (2 hops)', 'app.profiles → app.users → app.teams (2 hops)']);
    expect(paths.items.map((i) => i.detail)).toEqual([
      ['profiles.user_id = users.id · one→one · fk', 'users.id = teams.created_by · one→many, optional · fk · audit'],
      ['profiles.user_id = users.id · one→one · fk', 'users.id = teams.owner_id · one→many · fk · audit'],
    ]);
    expect(paths.items.map((i) => i.data!['relationships'])).toEqual([
      ['app.profiles.profiles_user_fk', 'app.teams.teams_created_by_fk'],
      ['app.profiles.profiles_user_fk', 'app.teams.teams_owner_fk'],
    ]);
    expect(renderText(finalize(d, tiny, { now: NOW, budget: 1e9 }))).toBe([
      'tiny · extracted 2026-10-16 (dump) · no usage stats',
      '',
      'Join paths from app.profiles to app.teams (shortest first)',
      '- app.profiles → app.users → app.teams (2 hops)',
      '    profiles.user_id = users.id · one→one · fk',
      '    users.id = teams.created_by · one→many, optional · fk · audit',
      '- app.profiles → app.users → app.teams (2 hops)',
      '    profiles.user_id = users.id · one→one · fk',
      '    users.id = teams.owner_id · one→many · fk · audit',
      '',
      'Explorer: ?path=app.profiles%2Capp.teams',
      '',
    ].join('\n'));
  });

  it('lists at most three paths, the shortest only', () => {
    // app.users and app.projects are joined by three two-hop paths; a junction path would be two hops as well.
    expect(shortestPaths(tiny, 'app.users', 'app.projects', { includeAudit: true, max: 10 })).toHaveLength(3);
    const doc = structuredClone(tiny);
    doc.analysis.relationships.push({ id: 'app.memberships.memberships_project_fk', from: 'app.memberships', fromColumns: ['project_id'], to: 'app.projects', toColumns: ['id'], fromCardinality: 'many', fromOptional: false, audit: false });
    expect(shortestPaths(doc, 'app.users', 'app.projects', { includeAudit: true, max: 10 })).toHaveLength(4);
    const d = pathDraft(doc, 'app.users', 'app.projects', {}, nearest);
    expect(section(d, 'paths').items).toHaveLength(3);
    expect(section(d, 'paths').items.every((i) => i.data!['hops'] === 2)).toBe(true);
  });

  describe('without a declared path', () => {
    const doc = buildDocumentFromCatalog(makeCatalog({
      tables: {
        'app.orders': { columns: ['id', 'customer_id', 'customers_id', 'note'], pk: ['id'] },
        'app.customers': { columns: ['id', 'order_id', 'last_order_id'], pk: ['id'] },
        'app.regions': { columns: ['id'], pk: ['id'] },
      },
    }));

    it('says so and lists implied candidates in both directions in a separate section', () => {
      const d = pathDraft(doc, 'app.orders', 'app.customers', {}, nearest);
      expect(d.sections.map((s) => s.id)).toEqual(['paths', 'implied']);
      const paths = section(d, 'paths');
      expect(paths.title).toBe('Join paths from app.orders to app.customers');
      expect(paths.min).toBe(1);
      expect(paths.items).toEqual([{ text: 'No path through declared foreign keys between app.orders and app.customers.' }]);
      const implied = section(d, 'implied');
      expect(implied.title).toBe('Implied relationships (by column name, not declared; verify before joining)');
      expect(implied.noun).toBe('implied relationships');
      expect(implied.min).toBeUndefined();
      expect(implied.items).toEqual([
        { text: 'app.orders.customer_id ~ app.customers.id · implied by column name, no foreign key', data: { from: 'app.orders', column: 'customer_id', to: 'app.customers', toColumn: 'id', kind: 'implied' } },
        { text: 'app.orders.customers_id ~ app.customers.id · implied by column name, no foreign key', data: { from: 'app.orders', column: 'customers_id', to: 'app.customers', toColumn: 'id', kind: 'implied' } },
        { text: 'app.customers.order_id ~ app.orders.id · implied by column name, no foreign key', data: { from: 'app.customers', column: 'order_id', to: 'app.orders', toColumn: 'id', kind: 'implied' } },
      ]);
      expect(d.truncation).toEqual([{ section: 'paths', drop: 'items' }, { section: 'implied', drop: 'items' }, { section: 'paths', drop: 'detail' }]);
      expect(renderText(finalize(d, doc, { now: doc.catalog.database.extractedAt, budget: 1e9 }))).toBe([
        'test · extracted 2026-01-01 (dump) · no usage stats',
        '',
        'Join paths from app.orders to app.customers',
        '- No path through declared foreign keys between app.orders and app.customers.',
        '',
        'Implied relationships (by column name, not declared; verify before joining)',
        '- app.orders.customer_id ~ app.customers.id · implied by column name, no foreign key',
        '- app.orders.customers_id ~ app.customers.id · implied by column name, no foreign key',
        '- app.customers.order_id ~ app.orders.id · implied by column name, no foreign key',
        '',
        'Explorer: ?path=app.orders%2Capp.customers',
        '',
      ].join('\n'));
    });

    it('shows an empty implied section when nothing connects the tables', () => {
      const d = pathDraft(doc, 'app.orders', 'app.regions', {}, nearest);
      expect(section(d, 'implied').items).toEqual([]);
      expect(renderText(finalize(d, doc, { now: NOW, budget: 1e9 }))).toContain('Implied relationships (by column name, not declared; verify before joining)\n- (none)\n');
    });

    it('keeps the no-path line whatever the budget and drops implied candidates from the end', () => {
      const full = at(doc, 'app.orders', 'app.customers', 1e9);
      const a = at(doc, 'app.orders', 'app.customers', 1);
      expect(section(a, 'paths').items).toEqual([{ text: 'No path through declared foreign keys between app.orders and app.customers.' }]);
      expect(section(a, 'implied').items).toEqual([]);
      expect(a.omitted).toEqual([{ what: '3 more implied relationships', query: `verdant context path app.orders app.customers --budget ${Math.ceil(full.tokens / 100) * 100}` }]);
      expect(renderText(a)).toContain('\n- (3 omitted)\n');
    });

    it('never mixes a declared path with implied candidates', () => {
      const d = pathDraft(buildDocumentFromCatalog(makeCatalog({
        tables: { 'app.orders': { columns: ['id', 'customer_id', 'buyer_id'], pk: ['id'] }, 'app.customers': { columns: ['id'], pk: ['id'] } },
        fks: [['app.orders.buyer_id', 'app.customers.id', 'orders_buyer_fk']],
      })), 'app.orders', 'app.customers', {}, nearest);
      expect(d.sections.map((s) => s.id)).toEqual(['paths']);
      expect(section(d, 'paths').items[0]!.detail).toEqual(['orders.buyer_id = customers.id · many→one · fk']);
    });
  });

  describe('arguments', () => {
    it('rejects the same table twice, and a partition with its root', () => {
      for (const [doc, from, to, id] of [[tiny, 'app.users', 'app.users', 'app.users'], [pagila, 'public.payment_p2022_01', 'public.payment', 'public.payment'], [pagila, 'public.payment_p2022_01', 'public.payment_p2022_02', 'public.payment']] as const) {
        let error: unknown;
        try { pathDraft(doc, from, to, {}, nearest); } catch (e) { error = e; }
        expect(error, `${from} ${to}`).toBeInstanceOf(ContextError);
        expect(error).toMatchObject({ code: 'bad-argument', nearest: [], message: `path needs two different tables (both resolve to ${id})` });
      }
    });

    it('rejects an unknown table with the nearest matches', () => {
      let error: unknown;
      try { pathDraft(tiny, 'app.tasks', 'app.team', {}, (q) => [`${q}s`]); } catch (e) { error = e; }
      expect(error).toBeInstanceOf(ContextError);
      expect(error).toMatchObject({ code: 'unknown-table', nearest: ['app.teams'], message: 'unknown table "app.team"' });
      expect(() => pathDraft(tiny, 'app.task', 'app.teams', {}, nearest)).toThrow('unknown table "app.task"');
    });
  });

  it('resolves a partition to its root, says so in the title, and walks the partitions\' keys as the root\'s', () => {
    // Only the partitions declare the key to customer; the path is written in terms of the root.
    expect(pagila.analysis.relationships.filter((r) => r.from === 'public.payment')).toEqual([]);
    const d = pathDraft(pagila, 'public.payment_p2022_01', 'public.customer', {}, nearest);
    expect(d.args).toEqual({ from: 'public.payment', to: 'public.customer' });
    // The note is in the title, never among the join lines, where it would read as a hop.
    expect(section(d, 'paths').title).toBe('Join paths from public.payment to public.customer (shortest first) (public.payment_p2022_01 is a partition of public.payment; showing the root)');
    expect(section(d, 'paths').items).toEqual([{
      text: 'public.payment → public.customer (1 hop)',
      detail: ['payment.customer_id = customer.customer_id · many→one · fk'],
      data: { tables: ['public.payment', 'public.customer'], relationships: ['public.payment_p2022_01.payment_p2022_01_customer_id_fkey'], hops: 1 },
    }]);
    expect(d.explorerUrl).toBe('?path=public.payment%2Cpublic.customer');
    expect(d.fullQuery).toBe('verdant context path public.payment public.customer');
    const root = pathDraft(pagila, 'public.payment', 'public.customer', {}, nearest);
    expect(section(root, 'paths').title).toBe('Join paths from public.payment to public.customer (shortest first)');
    expect(root.sections[0]!.items).toEqual(d.sections[0]!.items);
    // The other end can be the partition too; the title carries the note either way.
    const reverse = pathDraft(pagila, 'public.customer', 'public.payment_p2022_03', {}, nearest);
    expect(section(reverse, 'paths').title).toBe('Join paths from public.customer to public.payment (shortest first) (public.payment_p2022_03 is a partition of public.payment; showing the root)');
    expect(section(reverse, 'paths').items[0]!.detail).toEqual(['customer.customer_id = payment.customer_id · one→many · fk']);
    // With no path at all, the note still sits in the title of the "no path" section.
    const none = structuredClone(pagila);
    none.analysis.relationships = [];
    expect(section(pathDraft(none, 'public.payment_p2022_01', 'public.customer', {}, nearest), 'paths').title).toBe('Join paths from public.payment to public.customer (public.payment_p2022_01 is a partition of public.payment; showing the root)');
  });

  it('labels a table outside the extracted schemas on a path and prints its full id in the join lines', async () => {
    const doc = buildDocumentFromCatalog(await extractDump(`
      CREATE SCHEMA app; CREATE SCHEMA other;
      CREATE TABLE app.users (id integer PRIMARY KEY);
      CREATE TABLE other.audit (id integer PRIMARY KEY, user_id integer REFERENCES app.users (id));
      CREATE TABLE other.notes (id integer PRIMARY KEY, person_id integer NOT NULL REFERENCES app.users (id));
    `, { includeSchemas: ['other'] }));
    expect(doc.catalog.tables.map((t) => t.id)).toEqual(['other.audit', 'other.notes']);
    const d = pathDraft(doc, 'other.audit', 'other.notes', {}, nearest);
    expect(section(d, 'paths').items).toEqual([{
      text: 'other.audit → app.users (outside the extracted schemas) → other.notes (2 hops)',
      detail: ['audit.user_id = app.users.id · many→one, optional · fk', 'app.users.id = notes.person_id · one→many · fk'],
      data: { tables: ['other.audit', 'app.users', 'other.notes'], relationships: ['other.audit.audit_user_id_fkey', 'other.notes.notes_person_id_fkey'], hops: 2 },
    }]);
    expect(() => pathDraft(doc, 'app.users', 'other.notes', {}, nearest)).toThrow(ContextError);
  });

  it('qualifies a table name in a join line when two tables on the paths share it', () => {
    const doc = buildDocumentFromCatalog(makeCatalog({
      tables: {
        'app.orders': { columns: ['id', 'user_id'], pk: ['id'] },
        'app.users': { columns: ['id'], pk: ['id'] },
        'legacy.users': { columns: ['id', 'user_id'], pk: ['id'] },
      },
      fks: [['app.orders.user_id', 'app.users.id', 'a_fk'], ['legacy.users.user_id', 'app.users.id', 'b_fk']],
    }));
    const d = pathDraft(doc, 'app.orders', 'legacy.users', {}, nearest);
    expect(section(d, 'paths').items[0]!.text).toBe('app.orders → app.users → legacy.users (2 hops)');
    expect(section(d, 'paths').items[0]!.detail).toEqual(['orders.user_id = app.users.id · many→one · fk', 'app.users.id = legacy.users.user_id · one→many · fk']);
  });

  describe('under budget', () => {
    it('fits the default budget on the synthetic schema', () => {
      expect(DEFAULT_BUDGETS.path).toBe(400);
      const a = at(big, 'billing.invoice', 'core.users', DEFAULT_BUDGETS.path);
      expect(a.tokens).toBeLessThanOrEqual(400);
      expect(a.omitted).toEqual([]);
      expect(texts(a, 'paths')).toEqual(['billing.invoice → core.users (1 hop)']);
      expect(section(a, 'paths').items[0]!.detail).toEqual(['invoice.created_by = users.id · many→one, optional · fk · audit']);
    });

    it('drops alternatives before join lines, keeps one path whatever the budget, and never exceeds the whole answer', () => {
      const full = at(tiny, 'app.users', 'app.projects', 1e9);
      expect(section(full, 'paths').items).toHaveLength(3);
      expect(full.omitted).toEqual([]);
      const hint = Math.ceil(full.tokens / 100) * 100;
      for (let budget = 1; budget <= full.tokens; budget++) {
        const a = at(tiny, 'app.users', 'app.projects', budget);
        expect(a.tokens, `at ${budget}`).toBeLessThanOrEqual(full.tokens);
        expect(a.tokens, `at ${budget}`).toBe(tokensOf(renderText(a)));
        expect(a.omitted.map((o) => o.query), `at ${budget}`).toEqual(a.omitted.map(() => `verdant context path app.users app.projects --budget ${hint}`));
        // The paths kept are the first of the whole answer, with their join lines; those go only once the
        // alternatives are gone, and the shortest path itself never does.
        const paths = section(a, 'paths');
        const kept = section(full, 'paths').items.slice(0, paths.items.length);
        if (paths.items[0]!.detail) expect(paths.items, `at ${budget}`).toEqual(kept);
        else expect(paths.items, `at ${budget}`).toEqual([{ text: `${kept[0]!.text} …`, data: kept[0]!.data }]);
      }
      expect(at(tiny, 'app.users', 'app.projects', hint)).toEqual(full);
      const least = at(tiny, 'app.users', 'app.projects', 1);
      expect(least.sections).toEqual([{ ...section(full, 'paths'), items: [{ text: `${texts(full, 'paths')[0]} …`, data: section(full, 'paths').items[0]!.data }], dropped: 2 }]);
      expect(least.omitted.map((o) => o.what)).toEqual(['2 more alternative paths', '2 detail lines for alternative paths']);
    });
  });

  it('does not depend on the order the document lists things in', () => {
    const cases: Array<[SchemaDocument, string, string]> = [
      [tiny, 'app.tasks', 'app.teams'], [tiny, 'app.profiles', 'app.teams'], [tiny, 'app.users', 'app.projects'],
      [pagila, 'public.payment_p2022_01', 'public.customer'], [pagila, 'public.actor', 'public.customer'],
      [big, 'billing.invoice', 'core.users'], [big, 'analytics.customer_event_28', 'billing.invoice'],
    ];
    for (const [doc, from, to] of cases) {
      const shuffled = structuredClone(doc);
      shuffled.catalog.tables.reverse();
      shuffled.catalog.columns.reverse();
      shuffled.catalog.constraints.reverse();
      shuffled.analysis.relationships.reverse();
      expect(pathDraft(shuffled, from, to, {}, nearest), `${from} to ${to}`).toEqual(pathDraft(doc, from, to, {}, nearest));
    }
  });
});

describe('impliedBetween', () => {
  const build = (tables: Record<string, { columns: string[]; pk?: string[] }>, fks: Array<[string, string, string?]> = []) => buildDocumentFromCatalog(makeCatalog({ tables, fks }));

  it('matches <table>_id and <singular>_id against a table whose key is id, sorted by column', () => {
    const doc = build({ 'app.orders': { columns: ['id', 'users_id', 'user_id', 'user', 'id_user', 'users'], pk: ['id'] }, 'app.users': { columns: ['id'], pk: ['id'] } });
    expect(impliedBetween(doc, 'app.orders', 'app.users')).toEqual([
      { from: 'app.orders', column: 'user_id', to: 'app.users', toColumn: 'id' },
      { from: 'app.orders', column: 'users_id', to: 'app.users', toColumn: 'id' },
    ]);
    expect(impliedBetween(doc, 'app.users', 'app.orders')).toEqual([]);
  });

  it('matches <table>_<pk> and <singular>_<pk> when the key is not id, and joins on that key', () => {
    const doc = build({
      'app.payment': { columns: ['payment_id', 'customer_id', 'customers_customer_id', 'customer_customer_id', 'customers_id'], pk: ['payment_id'] },
      'app.customers': { columns: ['customer_id'], pk: ['customer_id'] },
    });
    expect(impliedBetween(doc, 'app.payment', 'app.customers').map((e) => [e.column, e.toColumn])).toEqual([
      ['customer_customer_id', 'customer_id'], ['customer_id', 'customer_id'], ['customers_customer_id', 'customer_id'], ['customers_id', 'customer_id'],
    ]);
  });

  it('falls back to id when the table has no single-column primary key', () => {
    const doc = build({
      'app.lines': { columns: ['order_id', 'orders_id'] },
      'app.orders': { columns: ['id', 'seq'], pk: ['id', 'seq'] },
      'app.keyless': { columns: ['id'] },
      'app.things': { columns: ['keyless_id'] },
    });
    expect(impliedBetween(doc, 'app.lines', 'app.orders').map((e) => [e.column, e.toColumn])).toEqual([['order_id', 'id'], ['orders_id', 'id']]);
    expect(impliedBetween(doc, 'app.things', 'app.keyless')).toEqual([{ from: 'app.things', column: 'keyless_id', to: 'app.keyless', toColumn: 'id' }]);
  });

  it('singularises ies, ses and a trailing s', () => {
    const doc = build({
      'app.rows': { columns: ['category_id', 'categories_id', 'status_id', 'statuses_id', 'address_id', 'team_id', 'teams_id', 'categorie_id', 'statuse_id'] },
      'app.categories': { columns: ['id'], pk: ['id'] },
      'app.statuses': { columns: ['id'], pk: ['id'] },
      'app.addresses': { columns: ['id'], pk: ['id'] },
      'app.teams': { columns: ['id'], pk: ['id'] },
      'app.sheep': { columns: ['id'], pk: ['id'] },
    });
    const columns = (to: string) => impliedBetween(doc, 'app.rows', to).map((e) => e.column);
    expect(columns('app.categories')).toEqual(['categories_id', 'category_id']);
    expect(columns('app.statuses')).toEqual(['status_id', 'statuses_id']);
    expect(columns('app.addresses')).toEqual(['address_id']);
    expect(columns('app.teams')).toEqual(['team_id', 'teams_id']);
    expect(columns('app.sheep')).toEqual([]);
  });

  it('leaves out a column a declared foreign key to that table already covers', () => {
    const doc = build(
      { 'app.orders': { columns: ['id', 'user_id', 'users_id'], pk: ['id'] }, 'app.users': { columns: ['id'], pk: ['id'] }, 'app.groups': { columns: ['id'], pk: ['id'] } },
      [['app.orders.user_id', 'app.users.id', 'orders_user_fk'], ['app.orders.users_id', 'app.groups.id', 'orders_group_fk']],
    );
    // users_id points at groups by declaration, so it is still a candidate for users.
    expect(impliedBetween(doc, 'app.orders', 'app.users')).toEqual([{ from: 'app.orders', column: 'users_id', to: 'app.users', toColumn: 'id' }]);
  });

  it('counts a partition\'s declared key as the root\'s', () => {
    expect(impliedBetween(pagila, 'public.payment', 'public.customer')).toEqual([]);
    expect(impliedBetween(pagila, 'public.payment', 'public.rental')).toEqual([]);
    const doc = structuredClone(pagila);
    doc.catalog.constraints = doc.catalog.constraints.filter((c) => !(c.kind === 'foreign' && c.references?.table === 'public.customer' && c.table.startsWith('public.payment_p')));
    expect(impliedBetween(doc, 'public.payment', 'public.customer')).toEqual([{ from: 'public.payment', column: 'customer_id', to: 'public.customer', toColumn: 'customer_id' }]);
  });
});
