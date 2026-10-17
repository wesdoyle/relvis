import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractDump, DumpParseError } from '../src/extract/dump/index.ts';
import { buildDocumentFromCatalog } from '../src/index.ts';

const tiny = readFileSync(new URL('../fixtures/tiny-schema.sql', import.meta.url), 'utf8');
const tinyExtra = readFileSync(new URL('../fixtures/tiny-extra-schema.sql', import.meta.url), 'utf8');
const pagila = readFileSync(new URL('../fixtures/pagila-schema.sql', import.meta.url), 'utf8');

describe('extractDump', () => {
  it('extracts the tiny fixture', async () => {
    const c = await extractDump(tiny);
    expect(c.database.source).toBe('dump');
    expect(c.tables.map((t) => t.id)).toEqual(['app.memberships', 'app.open_tasks', 'app.profiles', 'app.projects', 'app.tasks', 'app.teams', 'app.users']);
    expect(c.tables.find((t) => t.id === 'app.open_tasks')?.kind).toBe('view');
    expect(c.tables.every((t) => t.rowEstimate === null && t.sizeBytes === null)).toBe(true);
    const status = c.columns.find((x) => x.table === 'app.users' && x.name === 'status')!;
    expect(status).toMatchObject({ type: 'app.status', nullable: false, default: "'active'::app.status" });
    const fk = c.constraints.find((k) => k.id === 'app.teams.teams_created_by_fk')!;
    expect(fk.references).toMatchObject({ table: 'app.users', columns: ['id'], onDelete: 'set null', onUpdate: 'no action' });
    const idx = c.indexes.find((i) => i.id === 'app.projects.projects_team_name_idx')!;
    expect(idx).toMatchObject({ unique: true, columns: ['team_id', 'name'], predicate: '(parent_id IS NULL)', method: 'btree' });
    expect(c.types.find((t) => t.id === 'app.status')).toMatchObject({ kind: 'enum', labels: ['active', 'disabled'], comment: 'Account status' });
    expect(c.viewDependencies).toEqual([{ view: 'app.open_tasks', references: 'app.projects' }, { view: 'app.open_tasks', references: 'app.tasks' }]);
    expect(c.extraction.warnings.some((w) => w.code === 'dump_no_stats')).toBe(true);
    expect(c.sequences).toEqual([{ id: 'app.users_id_seq', schema: 'app', name: 'users_id_seq', ownedBy: { table: 'app.users', column: 'id' } }]);
    const id = c.columns.find((x) => x.table === 'app.users' && x.name === 'id')!;
    expect(id.sequence).toBe('app.users_id_seq');
    expect(id.default).toBe("nextval('app.users_id_seq'::regclass)");
  });
  it('extracts Pagila partitions and sequences', async () => {
    const c = await extractDump(pagila);
    expect(c.tables.find((t) => t.id === 'public.payment')?.kind).toBe('partitioned');
    const p1 = c.tables.find((t) => t.id === 'public.payment_p2022_01')!;
    expect(p1.kind).toBe('partition');
    expect(p1.partitionOf).toBe('public.payment');
    expect(p1.partitionBound).toMatch(/^FOR VALUES FROM/);
    expect(c.sequences.find((s) => s.id === 'public.actor_actor_id_seq')).toMatchObject({ ownedBy: null });
  });
  it('honours schema filters and warns on external FK targets (Review Focus 2)', async () => {
    const sql = tiny + '\n' + tinyExtra;
    const c = await extractDump(sql, { includeSchemas: ['other'] });
    expect(c.tables.every((t) => t.schema === 'other')).toBe(true);
    expect(c.tables.map((t) => t.id)).toContain('other.audit');
    expect(c.constraints.find((k) => k.kind === 'foreign')?.references?.table).toBe('app.users');
    expect(c.extraction.warnings.some((w) => w.code === 'fk_target_excluded')).toBe(true);
  });
  it('reports statement and line on a syntax error', async () => {
    const bad = 'CREATE TABLE ok (a int);\n\nCREATE TABLE broken (a int,;\n';
    await expect(extractDump(bad)).rejects.toBeInstanceOf(DumpParseError);
    await expect(extractDump(bad)).rejects.toMatchObject({ line: 3 });
    await expect(extractDump(bad)).rejects.toMatchObject({ statement: expect.stringContaining('CREATE TABLE broken') });
  });
  it('strips \\restrict lines from modern pg_dump output', async () => {
    const c = await extractDump('\\restrict abc\n' + tiny + '\\unrestrict abc\n');
    expect(c.tables.length).toBe(7);
  });
  it('slices statements by byte offset after non-ASCII text', async () => {
    const sql = tiny.replace('CREATE INDEX tasks_project_idx', "COMMENT ON TABLE app.users IS 'café ☕';\nCREATE INDEX tasks_project_idx");
    const c = await extractDump(sql);
    expect(c.indexes.find((i) => i.id === 'app.tasks.tasks_project_idx')?.definition).toBe('CREATE INDEX tasks_project_idx ON app.tasks USING btree (project_id)');
    expect(c.tables.find((t) => t.id === 'app.users')?.comment).toBe('café ☕');
  });
  it('records identity mode from ALTER COLUMN ADD GENERATED', async () => {
    const c = await extractDump('CREATE TABLE app.t (id integer);\nALTER TABLE ONLY app.t ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (SEQUENCE NAME app.t_id_seq START WITH 1 INCREMENT BY 1 NO MINVALUE NO MAXVALUE CACHE 1);\n');
    expect(c.columns.find((x) => x.name === 'id')).toMatchObject({ identity: 'always', nullable: false });
  });
  it('derives view columns from aliases and set operations, and ignores CTE names as dependencies', async () => {
    const c = await extractDump(`CREATE TABLE s.a (x int, y int);
CREATE TABLE s.b (x int, y int);
CREATE VIEW s.u AS SELECT x, y FROM s.a UNION ALL SELECT x, y FROM s.b;
CREATE VIEW s.al (p, q) AS SELECT x, y FROM s.a;
CREATE VIEW s.c AS WITH recent AS (SELECT x FROM s.a) SELECT x FROM recent;
`);
    const names = (t: string) => c.columns.filter((x) => x.table === t).map((x) => x.name);
    expect(names('s.u')).toEqual(['x', 'y']);
    expect(names('s.al')).toEqual(['p', 'q']);
    expect(c.viewDependencies.filter((d) => d.view === 's.c')).toEqual([{ view: 's.c', references: 's.a' }]);
  });
});

describe('extractDump: non-integer type modifiers and walker failures', () => {
  it('formats string and identifier type modifiers (PostGIS)', async () => {
    const c = await extractDump('CREATE TABLE s.g (a public.geometry(Point,4326), b public.geography(Polygon), c s.t(\'abc\', 1.5));\n');
    const type = (n: string) => c.columns.find((x) => x.table === 's.g' && x.name === n)?.type;
    expect(type('a')).toBe('public.geometry(Point,4326)');
    expect(type('b')).toBe('public.geography(Polygon)');
    expect(type('c')).toBe('s.t(abc,1.5)');
  });
});

describe('extractDump: index key columns', () => {
  it('flags expression keys and leaves INCLUDE columns out of columns', async () => {
    const c = await extractDump(tinyExtra);
    expect(c.indexes.find((i) => i.name === 'items_tenant_lower_name_idx')).toMatchObject({ columns: ['tenant_id'], expressions: true, unique: true });
    expect(c.indexes.find((i) => i.name === 'items_code_idx')).toMatchObject({ columns: ['code'], expressions: false, unique: true });
    expect(c.indexes.find((i) => i.name === 'items_pkey')).toMatchObject({ columns: ['id'], expressions: false });
  });
  it('an expression unique index does not make an FK one-to-one', async () => {
    const doc = buildDocumentFromCatalog(await extractDump(tinyExtra));
    expect(doc.analysis.relationships.find((r) => r.id === 'other.items.items_tenant_fk')?.fromCardinality).toBe('many');
  });
});

describe('extractDump: check, exclusion and replaced views', () => {
  it('derives check-constraint columns from the expression, in table column order', async () => {
    const c = await extractDump(tinyExtra);
    expect(c.constraints.find((k) => k.name === 'periods_order_check')).toMatchObject({ kind: 'check', columns: ['starts', 'ends'] });
  });
  it('renders exclusion constraints as pg_get_constraintdef does, with their columns', async () => {
    const c = await extractDump(tinyExtra + `CREATE TABLE other.slots (id integer, during tstzrange, CONSTRAINT slots_excl EXCLUDE USING gist (during WITH &&, (id + 1) WITH =) WHERE (id > 0), note text);\n`);
    expect(c.constraints.find((k) => k.name === 'periods_during_excl')).toMatchObject({ kind: 'exclusion', columns: ['during'], definition: 'EXCLUDE USING gist (during WITH &&)' });
    expect(c.constraints.find((k) => k.name === 'slots_excl')).toMatchObject({ columns: ['during'], definition: 'EXCLUDE USING gist (during WITH &&, (id + 1) WITH =) WHERE (id > 0)' });
  });
  it('CREATE OR REPLACE VIEW replaces the stub view columns and dependencies', async () => {
    const c = await extractDump(tinyExtra);
    expect(c.columns.filter((x) => x.table === 'other.period_view').map((x) => [x.ordinal, x.name])).toEqual([[1, 'id'], [2, 'starts']]);
    expect(c.viewDependencies.filter((d) => d.view === 'other.period_view')).toEqual([{ view: 'other.period_view', references: 'other.periods' }]);
  });
});
