import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { extractLive } from '../src/extract/live/index.ts';
import { dockerAvailable, usePostgres } from './helpers/docker-pg.ts';

const tiny = fileURLToPath(new URL('../fixtures/tiny-schema.sql', import.meta.url));
const extra = fileURLToPath(new URL('../fixtures/tiny-extra-schema.sql', import.meta.url));
const pagila = fileURLToPath(new URL('../fixtures/pagila-schema.sql', import.meta.url));

describe.skipIf(!dockerAvailable())('extractLive', () => {
  const pg = usePostgres();

  it('extracts the tiny fixture faithfully', async () => {
    const url = pg.database([tiny]);
    const c = await extractLive(url);
    expect(c.database.source).toBe('live');
    expect(c.schemas.map((s) => s.name)).toEqual(['app']);
    expect(c.tables.map((t) => t.id)).toEqual(['app.memberships', 'app.open_tasks', 'app.profiles', 'app.projects', 'app.tasks', 'app.teams', 'app.users']);
    expect(c.tables.find((t) => t.id === 'app.open_tasks')?.kind).toBe('view');
    expect(c.tables.find((t) => t.id === 'app.users')?.comment).toBe('People who can log in');
    // never analyzed -> null, not -1
    expect(c.tables.find((t) => t.id === 'app.users')?.rowEstimate).toBeNull();
    const email = c.columns.find((x) => x.table === 'app.users' && x.name === 'email')!;
    expect(email).toMatchObject({ type: 'text', nullable: false, comment: 'Unique login email' });
    const status = c.columns.find((x) => x.table === 'app.users' && x.name === 'status')!;
    expect(status.type).toBe('app.status');
    expect(status.default).toBe("'active'::app.status");
    const fk = c.constraints.find((k) => k.id === 'app.teams.teams_created_by_fk')!;
    expect(fk.references).toMatchObject({ table: 'app.users', columns: ['id'], onDelete: 'set null', onUpdate: 'no action', match: 'simple' });
    expect(c.constraints.find((k) => k.id === 'app.memberships.memberships_pkey')?.columns).toEqual(['user_id', 'team_id']);
    const idx = c.indexes.find((i) => i.id === 'app.projects.projects_team_name_idx')!;
    expect(idx).toMatchObject({ unique: true, columns: ['team_id', 'name'], predicate: '(parent_id IS NULL)', method: 'btree' });
    expect(c.types.find((t) => t.id === 'app.status')).toMatchObject({ kind: 'enum', labels: ['active', 'disabled'], comment: 'Account status' });
    expect(c.sequences).toEqual([{ id: 'app.users_id_seq', schema: 'app', name: 'users_id_seq', ownedBy: { table: 'app.users', column: 'id' } }]);
    expect(c.columns.find((x) => x.table === 'app.users' && x.name === 'id')?.sequence).toBe('app.users_id_seq');
    expect(c.columns.find((x) => x.table === 'app.users' && x.name === 'id')?.default).toBe("nextval('app.users_id_seq'::regclass)");
    expect(c.viewDependencies).toEqual([{ view: 'app.open_tasks', references: 'app.projects' }, { view: 'app.open_tasks', references: 'app.tasks' }]);
  });

  it('keeps FKs that point outside the included schemas and warns', async () => {
    const url = pg.database([tiny, extra]);
    const c = await extractLive(url, { includeSchemas: ['other'] });
    expect(c.tables.map((t) => t.id)).toEqual(['other.audit', 'other.audit_counts', 'other.base', 'other.child', 'other.ids', 'other.items', 'other.pair', 'other.pair_ref', 'other.period_view', 'other.periods', 'other.tenants']);
    const fk = c.constraints.find((k) => k.id === 'other.audit.audit_user_fk')!;
    expect(fk.references?.table).toBe('app.users');
    expect(fk.references?.onDelete).toBe('cascade');
    expect(c.extraction.warnings.some((w) => w.code === 'fk_target_excluded')).toBe(true);
  });

  it('excludeSchemas drops a schema without warnings', async () => {
    const url = pg.database([tiny, extra]);
    const c = await extractLive(url, { excludeSchemas: ['other'] });
    expect(c.tables.every((t) => t.id.startsWith('app.'))).toBe(true);
    expect(c.tables.length).toBe(7);
    expect(c.extraction.warnings).toEqual([]);
  });

  it('maps identity, generated, inheritance, composite FKs and materialized views', async () => {
    const url = pg.database([tiny, extra]);
    const c = await extractLive(url);
    expect(c.schemas.map((x) => x.name)).toEqual(['app', 'other']);
    const col = (t: string, n: string) => c.columns.find((x) => x.table === t && x.name === n)!;
    expect(col('other.ids', 'id')).toMatchObject({ identity: 'always', default: null });
    expect(col('other.ids', 'doubled')).toMatchObject({ generated: '(id * 2)', default: null });
    expect(c.tables.find((t) => t.id === 'other.child')).toMatchObject({ inherits: ['other.base'], kind: 'table', partitionOf: null });
    const pf = c.constraints.find((k) => k.id === 'other.pair_ref.pair_ref_fk')!;
    expect(pf.columns).toEqual(['pb', 'pa']);
    expect(pf.references?.columns).toEqual(['b', 'a']);
    expect(c.tables.find((t) => t.id === 'other.audit_counts')?.kind).toBe('materialized_view');
    expect(c.viewDependencies).toContainEqual({ view: 'other.audit_counts', references: 'other.audit' });
    expect(c.indexes.find((i) => i.name === 'items_tenant_lower_name_idx')).toMatchObject({ columns: ['tenant_id'], expressions: true, unique: true });
    expect(c.constraints.find((k) => k.name === 'periods_order_check')).toMatchObject({ columns: ['starts', 'ends'], definition: 'CHECK ((ends > starts))' });
    expect(c.constraints.find((k) => k.name === 'periods_during_excl')).toMatchObject({ columns: ['during'], definition: 'EXCLUDE USING gist (during WITH &&)' });
    expect(c.indexes.find((i) => i.name === 'items_code_idx')).toMatchObject({ columns: ['code'], expressions: false, unique: true });
  });

  it('extracts Pagila including partitions', async () => {
    const url = pg.database([pagila]);
    const c = await extractLive(url);
    const payment = c.tables.find((t) => t.id === 'public.payment')!;
    expect(payment.kind).toBe('partitioned');
    const p1 = c.tables.find((t) => t.id === 'public.payment_p2022_01')!;
    expect(p1.kind).toBe('partition');
    expect(p1.partitionOf).toBe('public.payment');
    expect(p1.partitionBound).toMatch(/^FOR VALUES FROM/);
    expect(c.columns.find((x) => x.table === 'public.film' && x.name === 'rating')?.type).toBe('public.mpaa_rating');
    expect(c.constraints.filter((k) => k.kind === 'foreign').length).toBeGreaterThan(10);
    expect(c.sequences.find((s) => s.id === 'public.actor_actor_id_seq')).toMatchObject({ ownedBy: null });
  });

  it('a table locked by another session is read without waiting: lock-taking details are skipped with one warning', async () => {
    const url = pg.database([tiny]);
    const holder = postgres(url, { max: 1, onnotice: () => {} });
    try {
      await holder.begin(async (tx) => {
        await tx`lock table app.users in access exclusive mode`;
        const started = Date.now();
        const c = await extractLive(url);
        expect(Date.now() - started).toBeLessThan(4000);
        expect(c.tables.find((t) => t.id === 'app.users')?.sizeBytes).toBeNull();
        expect(c.tables.find((t) => t.id === 'app.teams')?.sizeBytes).toBeGreaterThan(0);
        expect(c.columns.find((x) => x.table === 'app.users' && x.name === 'id')?.default).toBeNull();
        expect(c.columns.find((x) => x.table === 'app.memberships' && x.name === 'joined_at')?.default).toBe('now()');
        expect(c.extraction.warnings).toEqual([{ code: 'table_locked', message: '1 table was locked by another session (app.users): their column defaults, constraint definitions, indexes, partition bounds and sizes were not read.' }]);
      });
    } finally { await holder.end({ timeout: 5 }); }
  });
});
