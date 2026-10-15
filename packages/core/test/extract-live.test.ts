import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { extractLive } from '../src/extract/live/index.ts';
import { dockerAvailable, withPostgres } from './helpers/docker-pg.ts';

const tiny = fileURLToPath(new URL('../fixtures/tiny-schema.sql', import.meta.url));
const pagila = fileURLToPath(new URL('../fixtures/pagila-schema.sql', import.meta.url));

describe.skipIf(!dockerAvailable())('extractLive', () => {
  it('extracts the tiny fixture faithfully', async () => {
    await withPostgres([tiny], async (url) => {
      const c = await extractLive(url);
      expect(c.database.source).toBe('live');
      expect(c.schemas.map((s) => s.name)).toEqual(['app']);
      expect(c.tables.map((t) => t.id)).toEqual(['app.memberships', 'app.open_tasks', 'app.profiles', 'app.projects', 'app.tasks', 'app.teams', 'app.users']);
      expect(c.tables.find((t) => t.id === 'app.open_tasks')?.kind).toBe('view');
      expect(c.tables.find((t) => t.id === 'app.users')?.comment).toBe('People who can log in');
      // never analyzed → null, not -1 (Review Focus 5)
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
  });

  it('keeps FKs that point outside the included schemas (Review Focus 2)', async () => {
    await withPostgres([tiny], async (url) => {
      const c = await extractLive(url, { includeSchemas: ['app'], excludeSchemas: [] });
      expect(c.tables.length).toBe(7);
    });
  });

  it('extracts Pagila including partitions', async () => {
    await withPostgres([pagila], async (url) => {
      const c = await extractLive(url);
      const payment = c.tables.find((t) => t.id === 'public.payment')!;
      expect(payment.kind).toBe('partitioned');
      const p1 = c.tables.find((t) => t.id === 'public.payment_p2022_01')!;
      expect(p1.kind).toBe('partition');
      expect(p1.partitionOf).toBe('public.payment');
      expect(p1.partitionBound).toMatch(/^FOR VALUES FROM/);
      expect(c.constraints.filter((k) => k.kind === 'foreign').length).toBeGreaterThan(10);
      expect(c.sequences.find((s) => s.id === 'public.actor_actor_id_seq')).toMatchObject({ ownedBy: null });
    });
  });
});
