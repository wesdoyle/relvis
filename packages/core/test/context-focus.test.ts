import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildDocumentFromCatalog, compareFindings, extractDump, neighborhood, parseDocument, type Finding, type Relationship, type SchemaDocument } from '../src/index.ts';
import { focusDraft } from '../src/context/focus.ts';
import { finalize, tokensOf } from '../src/context/budget.ts';
import { DEFAULT_BUDGETS } from '../src/context/common.ts';
import { renderText } from '../src/context/render.ts';
import { ContextError, type ContextAnswer, type Draft, type Item, type Section } from '../src/context/types.ts';
import { makeCatalog } from './helpers/catalog.ts';

const load = (n: string) => parseDocument(JSON.parse(readFileSync(new URL(`../fixtures/${n}.json`, import.meta.url), 'utf8')));
const tiny = load('tiny');
const pagila = load('pagila');
const big = load('synthetic-500');
const NOW = '2026-10-20T00:00:00Z';
const nearest = () => ['app.users'];

const section = (d: Draft | ContextAnswer, id: string): Section => d.sections.find((s) => s.id === id)!;
const texts = (d: Draft | ContextAnswer, id: string): string[] => section(d, id).items.map((i) => i.text);
const item = (d: Draft | ContextAnswer, id: string, table: string): Item => section(d, id).items.find((i) => i.data!['id'] === table)!;
const hops = (d: Draft | ContextAnswer): Section[] => d.sections.filter((s) => s.id.startsWith('hop'));
const at = (doc: SchemaDocument, table: string, depth: 1 | 2 | 3, budget: number) => finalize(focusDraft(doc, table, depth, {}, nearest), doc, { now: NOW, budget });

/** The join line the answer is expected to carry for a relationship, written without the query's own helpers. */
const joinLine = (r: Relationship): string => {
  const name = (id: string) => id.split('.')[1]!;
  return `${name(r.from)}.${r.fromColumns.join('+')} → ${name(r.to)}.${r.toColumns.join('+')} · ${r.fromCardinality}→one${r.fromOptional ? ', optional' : ''} · fk${r.audit ? ' · audit' : ''}`;
};

describe('focus', () => {
  it('describes the table, its columns, keys, indexes and direct relations', () => {
    const d = focusDraft(tiny, 'app.users', 1, {}, nearest);
    expect(d.kind).toBe('focus');
    expect(d.args).toEqual({ table: 'app.users', depth: 1 });
    expect(d.sections.map((s) => s.id)).toEqual(['table', 'columns', 'keys', 'indexes', 'hop1']);

    const table = section(d, 'table');
    expect(table.title).toBe('app.users');
    expect(table.min).toBe(1);
    expect(table.items).toEqual([{
      text: 'app.users · table in schema app · cluster app · rows ? · size ?',
      detail: ['— People who can log in'],
      data: { id: 'app.users', kind: 'table', schema: 'app', cluster: 'app', rowEstimate: null, sizeBytes: null },
    }]);

    const columns = section(d, 'columns');
    expect(columns.title).toBe('Columns (4)');
    expect(columns.min).toBe(4);
    expect(columns.items).toEqual([
      { text: 'id integer NOT NULL', detail: ['default nextval(\'app.users_id_seq\'::regclass)'], data: { name: 'id', type: 'integer', nullable: false } },
      { text: 'email text NOT NULL', detail: ['— Unique login email'], data: { name: 'email', type: 'text', nullable: false } },
      { text: 'status app.status NOT NULL', detail: ['default \'active\'::app.status'], data: { name: 'status', type: 'app.status', nullable: false } },
      { text: 'created_at timestamp with time zone NOT NULL', detail: ['default now()'], data: { name: 'created_at', type: 'timestamp with time zone', nullable: false } },
    ]);

    expect(section(d, 'keys').title).toBe('Keys and constraints');
    expect(texts(d, 'keys')).toEqual(['primary key (id)', 'unique users_email_key (email)']);
    expect(section(d, 'keys').min).toBe(2);
    expect(section(d, 'indexes').title).toBe('Indexes (1)');
    expect(texts(d, 'indexes')).toEqual(['users_email_key: unique btree (email)']);

    expect(d.explorerUrl).toBe('?view=focus&t=app.users');
    expect(d.fullQuery).toBe('verdant context focus app.users --depth 1');
  });

  it('orders direct relations by importance, ties by id, and lists each join under one table', () => {
    const d = focusDraft(tiny, 'app.users', 1, {}, nearest);
    const hop1 = section(d, 'hop1');
    expect(hop1.title).toBe('Direct relations (4)');
    // app.memberships and app.tasks have the same importance.
    expect(tiny.analysis.importance['app.memberships']).toBe(tiny.analysis.importance['app.tasks']);
    expect(hop1.items.map((i) => i.text)).toEqual(['app.teams', 'app.memberships (junction app.users ↔ app.teams)', 'app.tasks', 'app.profiles']);
    expect(hop1.items.map((i) => i.data)).toEqual([
      { id: 'app.teams', cluster: 'app', hop: 1 }, { id: 'app.memberships', cluster: 'app', hop: 1 },
      { id: 'app.tasks', cluster: 'app', hop: 1 }, { id: 'app.profiles', cluster: 'app', hop: 1 },
    ]);
    // In relationship-id order: teams_created_by_fk sorts before teams_owner_fk.
    expect(item(d, 'hop1', 'app.teams').detail).toEqual([
      'teams.created_by → users.id · many→one, optional · fk · audit',
      'teams.owner_id → users.id · many→one · fk · audit',
    ]);
    expect(item(d, 'hop1', 'app.memberships').detail).toEqual([
      'memberships.team_id → teams.id · many→one · fk',
      'memberships.user_id → users.id · many→one · fk',
    ]);
    expect(item(d, 'hop1', 'app.tasks').detail).toEqual(['tasks.assignee_id → users.id · many→one, optional · fk']);
    expect(item(d, 'hop1', 'app.profiles').detail).toEqual(['profiles.user_id → users.id · one→one · fk']);
  });

  it('groups related tables by hop distance and lists every relationship exactly once', () => {
    const d = focusDraft(tiny, 'app.projects', 2, {}, nearest);
    expect(d.sections.map((s) => s.id)).toEqual(['table', 'columns', 'keys', 'indexes', 'hop1', 'hop2']);
    expect(section(d, 'hop1').title).toBe('Direct relations (3)');
    expect(texts(d, 'hop1')).toEqual(['app.teams', 'app.tasks', 'app.open_tasks (view)']);
    expect(section(d, 'hop2').title).toBe('2 hops away (2)');
    expect(texts(d, 'hop2')).toEqual(['app.users', 'app.memberships (junction app.users ↔ app.teams)']);
    expect(item(d, 'hop2', 'app.users').data).toEqual({ id: 'app.users', cluster: 'app', hop: 2 });

    // The focus table's own self reference is a key of the table, not a relation to another one.
    expect(texts(d, 'keys')).toEqual(['primary key (id)', 'self reference (parent_id) → (id)']);
    expect(texts(d, 'indexes')).toEqual(['projects_team_name_idx: unique btree (team_id, name) where (parent_id IS NULL)']);
    expect(item(d, 'hop1', 'app.open_tasks').detail).toEqual(['view reads from app.projects', 'view reads from app.tasks']);
    // A relationship leaving the focus is listed under its target; any other under its source.
    expect(item(d, 'hop1', 'app.teams').detail).toEqual([
      'projects.team_id → teams.id · many→one · fk',
      'teams.created_by → users.id · many→one, optional · fk · audit',
      'teams.owner_id → users.id · many→one · fk · audit',
    ]);
    expect(item(d, 'hop2', 'app.users').detail).toBeUndefined();

    const n = neighborhood(tiny, 'app.projects', { depth: 2, cap: 10_000, hidden: new Set(), includeAudit: true, collapseJunctions: false, includeViews: true });
    const expected = n.relationships.filter((r) => !(r.from === 'app.projects' && r.to === 'app.projects')).map(joinLine);
    expect(expected).toHaveLength(7);
    const lines = hops(d).flatMap((s) => s.items.flatMap((i) => i.detail ?? [])).filter((l) => l.includes(' → '));
    expect([...lines].sort()).toEqual([...expected].sort());
    expect(new Set(lines).size).toBe(lines.length);

    expect(d.explorerUrl).toBe('?view=focus&t=app.projects&d=2');
    expect(d.fullQuery).toBe('verdant context focus app.projects --depth 2');
  });

  it('adds a section for the third hop only when something is that far away', () => {
    const d = focusDraft(tiny, 'app.projects', 3, {}, nearest);
    expect(d.sections.map((s) => s.id)).toEqual(['table', 'columns', 'keys', 'indexes', 'hop1', 'hop2', 'hop3']);
    expect(section(d, 'hop3').title).toBe('3 hops away (1)');
    expect(section(d, 'hop3').items).toEqual([{ text: 'app.profiles', detail: ['profiles.user_id → users.id · one→one · fk'], data: { id: 'app.profiles', cluster: 'app', hop: 3 } }]);
    expect(d.explorerUrl).toBe('?view=focus&t=app.projects&d=3');
    // Everything is within two hops of app.users, so depth 3 adds nothing.
    expect(focusDraft(tiny, 'app.users', 3, {}, nearest).sections.map((s) => s.id)).toEqual(['table', 'columns', 'keys', 'indexes', 'hop1', 'hop2']);
  });

  it('lists a related table\'s self reference under that table', () => {
    const d = focusDraft(tiny, 'app.tasks', 1, {}, nearest);
    expect(item(d, 'hop1', 'app.projects').detail).toEqual(['projects.parent_id → projects.id · many→one, optional · fk', 'tasks.project_id → projects.id · many→one · fk']);
    expect(texts(d, 'keys')).toEqual(['primary key (id)']);
  });

  it('says which tables a focused view reads', () => {
    const d = focusDraft(tiny, 'app.open_tasks', 1, {}, nearest);
    expect(section(d, 'table').items[0]!.text).toBe('app.open_tasks · view in schema app · cluster app · rows ? · size ?');
    expect(section(d, 'table').items[0]!.detail).toBeUndefined();
    expect(texts(d, 'columns')).toEqual(['id unknown', 'title unknown', 'project unknown']);
    expect(texts(d, 'hop1')).toEqual(['app.projects', 'app.tasks']);
    expect(item(d, 'hop1', 'app.projects').detail).toEqual(['projects.parent_id → projects.id · many→one, optional · fk', 'read by view app.open_tasks']);
    expect(item(d, 'hop1', 'app.tasks').detail).toEqual(['tasks.project_id → projects.id · many→one · fk', 'read by view app.open_tasks']);
  });

  describe('partitions', () => {
    it('resolves a partition to its root, says so, and never lists a partition as a related table', () => {
      const d = focusDraft(pagila, 'public.payment_p2022_01', 1, {}, nearest);
      expect(d.args).toEqual({ table: 'public.payment', depth: 1 });
      const head = section(d, 'table');
      expect(head.title).toBe('public.payment');
      expect(head.items[0]!.text).toBe('public.payment · partitioned in schema public · cluster public · rows ? · size ?');
      expect(head.items[0]!.detail).toEqual(['public.payment_p2022_01 is a partition of public.payment; showing the root', '55 partitions']);
      expect(texts(d, 'keys')).toEqual(['primary key (payment_date, payment_id)']);
      expect(hops(d).flatMap((s) => s.items.map((i) => i.data!['id'])).sort()).toEqual([
        'public.customer', 'public.rental', 'public.rental_by_category', 'public.sales_by_film_category', 'public.sales_by_store', 'public.staff',
      ]);
      expect(d.explorerUrl).toBe('?view=focus&t=public.payment');
      expect(d.fullQuery).toBe('verdant context focus public.payment --depth 1');
      expect(focusDraft(pagila, 'public.payment', 1, {}, nearest).sections.slice(1)).toEqual(d.sections.slice(1));
      expect(section(focusDraft(pagila, 'public.payment', 1, {}, nearest), 'table').items[0]!.detail).toEqual(['55 partitions']);
    });

    it('lists the partitions\' foreign keys once, as the root\'s', () => {
      // Only the partitions declare these keys; six partitions carry each of them.
      expect(pagila.analysis.relationships.filter((r) => r.from === 'public.payment')).toEqual([]);
      const d = focusDraft(pagila, 'public.payment', 1, {}, nearest);
      expect(item(d, 'hop1', 'public.customer').detail).toContain('payment.customer_id → customer.customer_id · many→one · fk');
      expect(item(d, 'hop1', 'public.rental').detail).toContain('payment.rental_id → rental.rental_id · many→one · fk');
      expect(item(d, 'hop1', 'public.staff').detail).toContain('payment.staff_id → staff.staff_id · many→one · fk');
      const lines = hops(d).flatMap((s) => s.items.flatMap((i) => i.detail ?? []));
      expect(lines.filter((l) => l.startsWith('payment.'))).toHaveLength(3);
      expect(lines.some((l) => l.includes('payment_p'))).toBe(false);
      expect(item(d, 'hop1', 'public.sales_by_store').text).toBe('public.sales_by_store (view)');
      expect(item(d, 'hop1', 'public.sales_by_store').detail).toEqual(['view reads from public.payment', 'view reads from public.rental', 'view reads from public.staff']);
    });

    it('reports the root\'s rows and size with its partitions included, as the overview does', () => {
      const doc = structuredClone(pagila);
      for (const t of doc.catalog.tables) {
        if (t.partitionOf === 'public.payment') { t.rowEstimate = 100; t.sizeBytes = 8192; }
        if (t.id === 'public.payment') { t.rowEstimate = 0; t.sizeBytes = 0; }
      }
      const head = () => section(focusDraft(doc, 'public.payment', 1, {}, nearest), 'table').items[0]!;
      expect(head().text).toBe('public.payment · partitioned in schema public · cluster public · ~5.5k rows · 440 KB');
      expect(head().data).toMatchObject({ rowEstimate: 5500, sizeBytes: 55 * 8192 });
      doc.catalog.tables.find((t) => t.id === 'public.payment')!.rowEstimate = 9000;
      expect(head().data).toMatchObject({ rowEstimate: 9000 });
    });

    it('counts a view that reads a partition as reading the root', () => {
      const doc = structuredClone(pagila);
      doc.catalog.viewDependencies.push({ view: 'public.staff_list', references: 'public.payment_p2022_02' }, { view: 'public.staff_list', references: 'public.payment_p2022_03' });
      const d = focusDraft(doc, 'public.payment', 1, {}, nearest);
      expect(item(d, 'hop1', 'public.staff_list').detail).toEqual(['view reads from public.payment', 'view reads from public.staff']);
    });
  });

  describe('keys, indexes and column details', () => {
    const rich = async () => buildDocumentFromCatalog(await extractDump(`
      CREATE SCHEMA shop;
      CREATE TABLE shop.items (
        id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        sku text NOT NULL,
        email text,
        price numeric(10,2) NOT NULL DEFAULT 0,
        qty integer NOT NULL,
        total numeric GENERATED ALWAYS AS (price * qty) STORED,
        during tsrange,
        CONSTRAINT items_sku_key UNIQUE (sku),
        CONSTRAINT items_b_email_key UNIQUE (email, sku),
        CONSTRAINT items_price_check CHECK (price >= 0),
        CONSTRAINT items_no_overlap EXCLUDE USING gist (during WITH &&)
      );
      COMMENT ON COLUMN shop.items.price IS 'Unit price,
        before tax';
      COMMENT ON TABLE shop.items IS 'Things for sale.
        One row per SKU.';
      CREATE INDEX items_lower_email_idx ON shop.items USING btree (lower(email), (qty + 1)) WHERE (email IS NOT NULL);
      CREATE INDEX items_note_idx ON shop.items (coalesce(email, '(none)'));
      CREATE INDEX items_qty_idx ON shop.items USING hash (qty);
      CREATE MATERIALIZED VIEW shop.item_totals AS SELECT id, total FROM shop.items;
    `));

    it('lists default, identity, generated and comment lines in that order, each on one line', async () => {
      const d = focusDraft(await rich(), 'shop.items', 1, {}, nearest);
      const columns = section(d, 'columns').items;
      expect(columns.map((c) => c.text)).toEqual(['id integer NOT NULL', 'sku text NOT NULL', 'email text', 'price numeric(10,2) NOT NULL', 'qty integer NOT NULL', 'total numeric', 'during tsrange']);
      expect(columns[0]!.detail).toEqual(['identity by default']);
      expect(columns[3]!.detail).toEqual(['default 0', '— Unit price, before tax']);
      expect(columns[5]!.detail).toEqual(['generated price * qty']);
      expect(columns[6]!.detail).toBeUndefined();
      expect(section(d, 'table').items[0]!.detail).toEqual(['— Things for sale. One row per SKU.']);
    });

    it('lists the primary key, then unique constraints, then check and exclusion constraints, by name', async () => {
      const d = focusDraft(await rich(), 'shop.items', 1, {}, nearest);
      expect(texts(d, 'keys')).toEqual([
        'primary key (id)',
        'unique items_b_email_key (email, sku)',
        'unique items_sku_key (sku)',
        'exclusion items_no_overlap: EXCLUDE USING gist (during WITH &&)',
        'check items_price_check: CHECK (price >= 0)',
      ]);
    });

    it('shows an expression index by its key expressions, and the method and predicate of each index', async () => {
      const d = focusDraft(await rich(), 'shop.items', 1, {}, nearest);
      // The primary key's index is left to the keys section; the exclusion constraint's index is listed.
      expect(section(d, 'indexes').title).toBe('Indexes (6)');
      expect(texts(d, 'indexes')).toEqual([
        'items_b_email_key: unique btree (email, sku)',
        'items_lower_email_idx: btree (lower(email), (qty + 1)) where (email IS NOT NULL)',
        'items_no_overlap: gist (during)',
        'items_note_idx: btree (coalesce(email, \'(none)\'))',
        'items_qty_idx: hash (qty)',
        'items_sku_key: unique btree (sku)',
      ]);
    });

    it('labels a materialized view among the relations', async () => {
      const d = focusDraft(await rich(), 'shop.items', 1, {}, nearest);
      expect(section(d, 'hop1').items).toEqual([{ text: 'shop.item_totals (materialized view)', detail: ['view reads from shop.items'], data: { id: 'shop.item_totals', cluster: 'shop', hop: 1 } }]);
      expect(section(focusDraft(await rich(), 'shop.item_totals', 1, {}, nearest), 'table').items[0]!.text).toMatch(/^shop\.item_totals · materialized view in schema shop · /);
    });
  });

  it('qualifies a table name in a join line when two related tables share it', () => {
    const doc = buildDocumentFromCatalog(makeCatalog({
      tables: {
        'app.orders': { columns: ['id', 'user_id', 'old_user_id'], pk: ['id'] },
        'app.users': { columns: ['id'], pk: ['id'] },
        'legacy.users': { columns: ['id', 'order_id'], pk: ['id'] },
      },
      fks: [['app.orders.user_id', 'app.users.id', 'a_fk'], ['app.orders.old_user_id', 'legacy.users.id', 'b_fk'], ['legacy.users.order_id', 'app.orders.id', 'c_fk']],
    }));
    const d = focusDraft(doc, 'app.orders', 1, {}, nearest);
    expect(item(d, 'hop1', 'app.users').detail).toEqual(['orders.user_id → app.users.id · many→one · fk']);
    expect(item(d, 'hop1', 'legacy.users').detail).toEqual(['orders.old_user_id → legacy.users.id · many→one · fk', 'legacy.users.order_id → orders.id · many→one · fk']);
  });

  describe('findings', () => {
    it('lists the table\'s findings with their evidence', () => {
      const d = focusDraft(big, 'analytics.customer_event_28', 1, {}, nearest);
      expect(d.sections.at(-1)!.id).toBe('findings');
      const f = section(d, 'findings');
      expect(f.title).toBe('Findings (1)');
      expect(f.items).toEqual([{
        text: 'unused-table · severity high · confidence high — No reads and no writes in the statistics window.',
        detail: ['No reads in 212 days (counters since 2026-03-18).', '0 rows inserted, updated or deleted in 212 days (counters since 2026-03-18).'],
        data: { id: 'unused-table:analytics.customer_event_28', rule: 'unused-table', severity: 'high', confidence: 'high' },
      }]);
      expect(focusDraft(big, 'core.tenants', 1, {}, nearest).sections.some((s) => s.id === 'findings')).toBe(false);
    });

    it('names the index a finding is about, and sorts as the findings formatters do', () => {
      const doc = structuredClone(tiny);
      const finding = (rule: Finding['rule'], kind: 'table' | 'index', id: string, severity: Finding['severity']): Finding =>
        ({ id: `${rule}:${id}`, rule, category: 'cleanup', subject: { kind, id, table: 'app.users' }, severity, confidence: 'medium', summary: `${rule} summary.`, evidence: [`${rule} evidence.`] });
      doc.analysis.findings = [
        finding('static-table', 'table', 'app.users', 'low'),
        finding('unused-index', 'index', 'app.users.users_email_key', 'high'),
        finding('empty-table', 'table', 'app.users', 'low'),
        { ...finding('unused-table', 'table', 'app.teams', 'high'), subject: { kind: 'table', id: 'app.teams', table: 'app.teams' } },
      ];
      const f = section(focusDraft(doc, 'app.users', 1, {}, nearest), 'findings');
      expect(f.title).toBe('Findings (3)');
      expect(f.items.map((i) => i.text)).toEqual([
        'unused-index · severity high · confidence medium — unused-index summary. (app.users.users_email_key)',
        'empty-table · severity low · confidence medium — empty-table summary.',
        'static-table · severity low · confidence medium — static-table summary.',
      ]);
      expect(f.items[0]!.detail).toEqual(['unused-index evidence.']);
      const [staticTable, unusedIndex, emptyTable] = doc.analysis.findings as [Finding, Finding, Finding];
      expect(compareFindings(unusedIndex, staticTable)).toBeLessThan(0);
      // Two findings on one subject tie in the shared comparator; the finding id settles their order here.
      expect(compareFindings(staticTable, emptyTable)).toBe(0);
    });
  });

  describe('under budget', () => {
    it('fits the default budget on the biggest hub, keeps every column and reports the omitted relations', () => {
      const full = focusDraft(big, 'core.tenants', 1, {}, nearest);
      expect(section(full, 'hop1').title).toBe('Direct relations (316)');
      const a = at(big, 'core.tenants', 1, DEFAULT_BUDGETS.focus[1]);
      expect(DEFAULT_BUDGETS.focus[1]).toBe(500);
      expect(a.tokens).toBeLessThanOrEqual(500);
      expect(texts(a, 'columns')).toEqual(['id integer NOT NULL', 'name text NOT NULL', 'created_at timestamp with time zone NOT NULL']);
      expect(section(a, 'table').items[0]!.text).toBe('core.tenants · table in schema core · cluster core:tenants · ~15.6k rows · size ?');
      const kept = section(a, 'hop1').items.length;
      expect(kept).toBeGreaterThan(0);
      expect(kept).toBeLessThan(316);
      expect(section(a, 'hop1').items.map((i) => i.data!['id'])).toEqual(section(full, 'hop1').items.slice(0, kept).map((i) => i.data!['id']));
      // Join lines go before tables do, so every table still listed has lost its lines and is marked.
      expect(section(a, 'hop1').items.every((i) => i.text.endsWith(' …') && i.detail === undefined)).toBe(true);
      const strippedLines = section(full, 'hop1').items.slice(0, kept).reduce((n, i) => n + i.detail!.length, 0);
      expect(a.omitted.map((o) => o.what)).toEqual([`${316 - kept} more direct relations`, `${strippedLines} detail lines for direct relations`]);
      expect(renderText(a)).toMatch(/\nOmitted: \d+ more direct relations; \d+ detail lines for direct relations → verdant context focus core\.tenants --depth 1 --budget \d+00\n/);
    });

    it('empties the farther hop before the nearer one loses a join line or a table', () => {
      const full = focusDraft(big, 'core.tenants', 2, {}, nearest);
      expect(section(full, 'hop1').title).toBe('Direct relations (316)');
      expect(section(full, 'hop2').title).toBe('2 hops away (162)');
      const counts = (a: ContextAnswer, id: string) => ({ tables: section(a, id).items.length, withLines: section(a, id).items.filter((i) => i.detail).length });

      // Tight enough to cut into the second hop, loose enough to leave the first alone.
      const some = at(big, 'core.tenants', 2, 21_500);
      expect(counts(some, 'hop1')).toEqual({ tables: 316, withLines: section(full, 'hop1').items.filter((i) => i.detail).length });
      expect(counts(some, 'hop2').tables).toBeGreaterThan(0);
      expect(counts(some, 'hop2')).toMatchObject({ withLines: 0 });
      expect(counts(some, 'hop2').tables).toBeLessThan(162);

      const none = at(big, 'core.tenants', 2, 19_900);
      expect(counts(none, 'hop2').tables).toBe(0);
      expect(counts(none, 'hop1').tables).toBe(316);
      expect(renderText(none)).toContain('2 hops away (162)\n- (162 omitted)\n');

      const fewer = at(big, 'core.tenants', 2, DEFAULT_BUDGETS.focus[2]);
      expect(fewer.tokens).toBeLessThanOrEqual(1200);
      expect(counts(fewer, 'hop2').tables).toBe(0);
      expect(counts(fewer, 'hop1').tables).toBeGreaterThan(0);
      expect(counts(fewer, 'hop1').tables).toBeLessThan(316);
      expect(fewer.omitted.map((o) => o.what)).toEqual([
        `${316 - counts(fewer, 'hop1').tables} more direct relations`,
        expect.stringMatching(/^\d+ detail lines for direct relations$/),
        '162 more tables 2 hops away',
      ]);
    });

    it('never returns more than the untruncated answer, measures what it returns, and hints a budget that returns it whole', () => {
      const full = at(big, 'core.tenants', 2, 1e9);
      expect(full.omitted).toEqual([]);
      const hint = Math.ceil(full.tokens / 100) * 100;
      for (let budget = 1; budget <= full.tokens; budget += 100) {
        const a = at(big, 'core.tenants', 2, budget);
        expect(a.tokens, `at ${budget}`).toBeLessThanOrEqual(full.tokens);
        expect(a.tokens, `at ${budget}`).toBe(tokensOf(renderText(a)));
        expect(a.omitted.map((o) => o.query), `at ${budget}`).toEqual(a.omitted.map(() => `verdant context focus core.tenants --depth 2 --budget ${hint}`));
        // Whatever the budget, the first hop is untouched until the second is gone.
        const hop1 = section(a, 'hop1');
        if (hop1.dropped || hop1.items.some((i) => i.text.endsWith(' …'))) expect(section(a, 'hop2').items, `at ${budget}`).toHaveLength(0);
        expect(section(a, 'columns').items, `at ${budget}`).toHaveLength(3);
      }
      expect(at(big, 'core.tenants', 2, hint)).toEqual(full);
    });

    it('strips findings evidence first, then indexes after the relations, and column details last', () => {
      const doc = structuredClone(tiny);
      doc.analysis.findings = [{ id: 'static-table:app.users', rule: 'static-table', category: 'cleanup', subject: { kind: 'table', id: 'app.users', table: 'app.users' }, severity: 'low', confidence: 'low', summary: 'No writes.', evidence: ['0 rows written in 40 days.', 'Counters since 2026-09-01.'] }];
      const d = focusDraft(doc, 'app.users', 2, {}, nearest);
      expect(d.truncation).toEqual([
        { section: 'findings', drop: 'detail' },
        { section: 'hop2', drop: 'detail' }, { section: 'hop2', drop: 'items' },
        { section: 'hop1', drop: 'detail' }, { section: 'hop1', drop: 'items' },
        { section: 'indexes', drop: 'items' },
        { section: 'columns', drop: 'detail' },
      ]);
      // Steps name only sections the draft has, since the engine rejects an unknown one.
      expect(focusDraft(tiny, 'app.users', 1, {}, nearest).truncation.map((s) => s.section)).toEqual(['hop1', 'hop1', 'indexes', 'columns']);
      expect(focusDraft(tiny, 'app.projects', 3, {}, nearest).truncation.map((s) => s.section)).toEqual(['hop3', 'hop3', 'hop2', 'hop2', 'hop1', 'hop1', 'indexes', 'columns']);
      const least = finalize(d, doc, { now: NOW, budget: 1 });
      expect(least.sections.map((s) => [s.id, s.items.length])).toEqual([['table', 1], ['columns', 4], ['keys', 2], ['indexes', 0], ['hop1', 0], ['hop2', 0], ['findings', 1]]);
      expect(section(least, 'table').items[0]!.detail).toEqual(['— People who can log in']);
      expect(section(least, 'columns').items.every((i) => i.detail === undefined)).toBe(true);
    });
  });

  it('does not depend on the order the document lists things in', () => {
    const cases: Array<[SchemaDocument, string, 1 | 2 | 3]> = [
      [tiny, 'app.users', 1], [tiny, 'app.projects', 2], [tiny, 'app.projects', 3], [tiny, 'app.open_tasks', 2],
      [pagila, 'public.payment_p2022_01', 2], [pagila, 'public.film', 3],
      [big, 'core.tenants', 2], [big, 'analytics.customer_event_28', 3],
    ];
    for (const [doc, table, depth] of cases) {
      const shuffled = structuredClone(doc);
      shuffled.catalog.tables.reverse();
      shuffled.catalog.columns.reverse();
      shuffled.catalog.constraints.reverse();
      shuffled.catalog.indexes.reverse();
      shuffled.catalog.viewDependencies.reverse();
      shuffled.analysis.relationships.reverse();
      shuffled.analysis.junctions.reverse();
      shuffled.analysis.findings.reverse();
      expect(focusDraft(shuffled, table, depth, {}, nearest), `${table} at depth ${depth}`).toEqual(focusDraft(doc, table, depth, {}, nearest));
    }
  });

  it('rejects an unknown table with the nearest matches', () => {
    let error: unknown;
    try { focusDraft(tiny, 'app.user', 1, {}, (q) => [`${q}s`]); } catch (e) { error = e; }
    expect(error).toBeInstanceOf(ContextError);
    expect(error).toMatchObject({ code: 'unknown-table', nearest: ['app.users'], message: 'unknown table "app.user"' });
  });

  it('renders a table with no relations, keys, indexes or comment', () => {
    const doc = buildDocumentFromCatalog(makeCatalog({ tables: { 'app.lonely': { columns: ['id', 'note?'] } } }));
    delete doc.analysis.tableCluster['app.lonely'];
    doc.analysis.findings = [];
    const d = focusDraft(doc, 'app.lonely', 3, {}, nearest);
    expect(d.sections.map((s) => s.id)).toEqual(['table', 'columns', 'keys', 'indexes', 'hop1']);
    expect(section(d, 'table').items[0]!.data).toEqual({ id: 'app.lonely', kind: 'table', schema: 'app', cluster: null, rowEstimate: null, sizeBytes: null });
    expect(renderText(finalize(d, doc, { now: doc.catalog.database.extractedAt, budget: 500 }))).toBe([
      'test · extracted 2026-01-01 (dump) · no usage stats', '',
      'app.lonely', '- app.lonely · table in schema app · cluster (none) · rows ? · size ?', '',
      'Columns (2)', '- id integer NOT NULL', '- note integer', '',
      'Keys and constraints', '- (none)', '',
      'Indexes (0)', '- (none)', '',
      'Direct relations (0)', '- (none)', '',
      'Explorer: ?view=focus&t=app.lonely&d=3', '',
    ].join('\n'));
  });

  it('makes the explorer link absolute to a site url', () => {
    expect(focusDraft(tiny, 'app.users', 2, { siteUrl: 'https://example.test/docs/' }, nearest).explorerUrl).toBe('https://example.test/docs/index.html?view=focus&t=app.users&d=2');
  });
});
