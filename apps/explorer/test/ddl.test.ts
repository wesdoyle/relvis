import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseDocument } from '@flowerd/core/browser';
import { tableDdl, quoteIdent } from '../app/utils/ddl';
const doc = parseDocument(JSON.parse(readFileSync(resolve(process.cwd(), '../../packages/core/fixtures/tiny.json'), 'utf8')));
describe('tableDdl', () => {
  it('renders columns, PK, FKs and indexes', () => {
    const d = tableDdl(doc, 'app.projects');
    expect(d).toContain('CREATE TABLE app.projects (');
    expect(d).toContain('  budget numeric(12,2)');
    expect(d).toContain('  team_id integer NOT NULL');
    expect(d).toContain('PRIMARY KEY (id)');
    expect(d).toContain('ADD CONSTRAINT projects_parent_fk FOREIGN KEY (parent_id) REFERENCES app.projects (id)');
    expect(d).toContain('CREATE UNIQUE INDEX projects_team_name_idx');
  });
  it('returns an empty string for an unknown table', () => { expect(tableDdl(doc, 'nope.nope')).toBe(''); });

  const base = doc.catalog.tables.find((t) => t.id === 'app.projects')!;
  const baseCols = doc.catalog.columns.filter((c) => c.table === 'app.projects');
  const withTables = (tables: typeof doc.catalog.tables, extra: Partial<typeof doc.catalog> = {}) => ({ ...doc, catalog: { ...doc.catalog, tables: [...doc.catalog.tables, ...tables], ...extra } });

  it('emits PARTITION OF without a column list for partitions', () => {
    const part = { ...base, id: 'app.projects_2024', name: 'projects_2024', kind: 'partition' as const, partitionOf: 'app.projects', partitionBound: "FOR VALUES FROM ('2024-01-01') TO ('2025-01-01')" };
    const d = tableDdl(withTables([part]), part.id);
    expect(d).toContain("CREATE TABLE app.projects_2024 PARTITION OF app.projects FOR VALUES FROM ('2024-01-01') TO ('2025-01-01');");
    expect(d).not.toContain('NOT NULL');
  });
  it('emits a placeholder for views, with columns only in a comment', () => {
    const v = tableDdl(doc, 'app.open_tasks');
    expect(v).toContain('-- view definition not captured in the schema document');
    expect(v).toMatch(/^-- columns: .+$/m);
    expect(v).toContain('CREATE VIEW app.open_tasks AS ...;');
    expect(v).not.toMatch(/^ {2}\w+ \w+/m);
    const mv = { ...base, id: 'app.mv', name: 'mv', kind: 'materialized_view' as const };
    expect(tableDdl(withTables([mv]), 'app.mv')).toContain('CREATE MATERIALIZED VIEW app.mv AS ...;');
  });
  it('quotes identifiers that need it', () => {
    expect(quoteIdent('projects')).toBe('projects');
    expect(quoteIdent('UserData')).toBe('"UserData"');
    expect(quoteIdent('order')).toBe('"order"');
    expect(quoteIdent('we"ird')).toBe('"we""ird"');
    expect(quoteIdent('1abc')).toBe('"1abc"');
    // PostgreSQL reserved key words (SQL Key Words appendix), including those that may be function or type names.
    for (const w of ['end', 'desc', 'to', 'window', 'left', 'join', 'similar', 'current_user', 'analyze', 'fetch']) expect(quoteIdent(w)).toBe(`"${w}"`);
    // Non-reserved key words are valid column names.
    for (const w of ['index', 'view', 'name', 'type', 'position', 'between', 'value', 'year']) expect(quoteIdent(w)).toBe(w);
    const t = { ...base, id: 'public.UserData', schema: 'public', name: 'UserData', kind: 'table' as const };
    const cols = [{ ...baseCols[0]!, table: t.id, name: 'order', ordinal: 1 }, { ...baseCols[0]!, table: t.id, name: 'Id', ordinal: 2 }];
    const fk = { id: 'public.UserData.fk', table: t.id, kind: 'foreign' as const, name: 'Fk Name', columns: ['order'], definition: null, references: { table: 'app.projects', columns: ['id'], onDelete: 'no action' as const, onUpdate: 'no action' as const, match: 'simple' as const, deferrable: false, initiallyDeferred: false } };
    const d = tableDdl(withTables([t], { columns: [...doc.catalog.columns, ...cols], constraints: [...doc.catalog.constraints, fk] }), t.id);
    expect(d).toContain('CREATE TABLE public."UserData" (');
    expect(d).toMatch(/^ {2}"order" /m);
    expect(d).toMatch(/^ {2}"Id" /m);
    expect(d).toContain('ALTER TABLE public."UserData" ADD CONSTRAINT "Fk Name" FOREIGN KEY ("order") REFERENCES app.projects (id)');
  });
  it('skips indexes that back a constraint', () => {
    const d = tableDdl(doc, 'app.projects');
    expect(d).not.toContain('INDEX projects_pkey');
    const uq = { id: 'app.projects.projects_team_name_idx', table: 'app.projects', kind: 'unique' as const, name: 'projects_team_name_idx', columns: ['team_id', 'name'], references: null, definition: null };
    const d2 = tableDdl({ ...doc, catalog: { ...doc.catalog, constraints: [...doc.catalog.constraints, uq] } }, 'app.projects');
    expect(d2).toContain('ADD CONSTRAINT projects_team_name_idx UNIQUE');
    expect(d2).not.toContain('CREATE UNIQUE INDEX projects_team_name_idx');
  });
  it('renders MATCH FULL, DEFERRABLE and INITIALLY DEFERRED on foreign keys', () => {
    const cons = doc.catalog.constraints.map((k) => k.id === 'app.projects.projects_parent_fk' && k.references ? { ...k, references: { ...k.references, match: 'full' as const, deferrable: true, initiallyDeferred: true } } : k);
    const d = tableDdl({ ...doc, catalog: { ...doc.catalog, constraints: cons } }, 'app.projects');
    expect(d).toMatch(/projects_parent_fk FOREIGN KEY \(parent_id\) REFERENCES app.projects \(id\) MATCH FULL.* DEFERRABLE INITIALLY DEFERRED;/);
  });
});
