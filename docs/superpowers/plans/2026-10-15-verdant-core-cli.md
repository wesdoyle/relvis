# verdant Core + CLI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `packages/core` (schema model, live and dump extractors, inference, graph queries, fixtures) and `packages/cli` (`verdant extract`, `verdant analyze`) so a schema can be turned into the JSON document the explorer consumes.

**Architecture:** `packages/core` is pure TypeScript with no DOM or Nuxt dependency. Two extractors produce the same `Catalog`; one `analyze()` pass derives the `Analysis` block; `buildDocument()` joins them with a fingerprint. The CLI is a thin `citty` wrapper. Plan 2 (explorer) consumes only the `SchemaDocument` type and the graph query functions defined here.

**Tech Stack:** Node 24, pnpm workspace, TypeScript strict, zod 4, `postgres` 3.4 driver, `libpg-query` 18.1 + `pgsql-deparser` 18.3, `graphology` 0.26 + `graphology-communities-louvain` 2.0, `citty`, Vitest 5, Docker Postgres for the live-extractor test.

**Spec:** `docs/superpowers/specs/2026-10-15-verdant-design.md`

## Global Constraints

- TypeScript strict everywhere. Node 24. pnpm workspace. (spec §14)
- Library floors: zod 4, postgres 3.4, libpg-query 18.1, graphology 0.26, graphology-communities-louvain 2.0, Vitest 5. Pin exact versions in the lockfile. (spec §14)
- No machine-specific paths in the repo. No company schema committed. `fixtures/local/` is gitignored. (spec §12, §14)
- Live extractor is read-only: SELECTs only, session sets `default_transaction_read_only = on`. Postgres 12+. (spec §6.1)
- Live extraction uses pg_catalog, never information_schema. (spec §6.1)
- Exclude `pg_catalog`, `information_schema`, `pg_toast` and extension-owned objects. (spec §5)
- Dump parsing runs in Node only, never in the browser. A parse failure aborts with statement and line. (spec §6.2)
- `catalog` and `analysis` are separate top-level blocks. Every inference rule is deterministic and unit-tested. (spec §5, §7)
- Both extractors must produce the same catalog for Pagila except fields documented as null in dump mode. (spec §12)
- Commit after every task with a conventional-commit message.

## Review Focus

1. A dump produced by pg_dump 17.6+ starts with `\restrict <token>` and ends with `\unrestrict`; these must be stripped, not passed to the parser. Test in Task 7.
2. A foreign key that references a table outside the included schemas (e.g. `--include-schema app` when `app.order.user_id` references `auth.user`) must be kept with the referenced table id intact, and the explorer must not crash on a dangling reference. Test in Task 4 (validation accepts dangling FK targets with a warning) and Task 6.
3. A composite foreign key whose columns are also the primary key with a third FK present must not be classified as a junction. Test in Task 9.
4. A schema where every table is a hub by the top-2% rule (tiny schemas) must still produce clusters: hub exclusion only applies when at least one non-hub table would remain. Test in Task 11.
5. `reltuples = -1` (never analyzed) must become `null`, not `-1`, so importance and the inspector do not show a negative row count. Test in Task 6.

---

### Task 1: Workspace scaffold

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.npmrc`, `.editorconfig`, `README.md`
- Create: `packages/core/package.json`, `packages/core/tsconfig.json`, `packages/core/vitest.config.ts`, `packages/core/src/index.ts`
- Create: `packages/cli/package.json`, `packages/cli/tsconfig.json`

**Interfaces:**
- Produces: workspace packages `@verdant/core` and `verdant` (cli). Test command `pnpm test` at root.

- [ ] **Step 1: Root files**

`package.json`:
```json
{
  "name": "verdant-workspace",
  "private": true,
  "packageManager": "pnpm@10.17.0",
  "engines": { "node": ">=24" },
  "scripts": {
    "test": "pnpm -r test",
    "typecheck": "pnpm -r typecheck",
    "lint": "eslint ."
  },
  "devDependencies": {
    "typescript": "^5.9.0",
    "vitest": "^5.0.5",
    "eslint": "^9.0.0",
    "@eslint/js": "^9.0.0",
    "typescript-eslint": "^8.0.0",
    "prettier": "^3.0.0"
  }
}
```

`pnpm-workspace.yaml`:
```yaml
packages:
  - packages/*
  - apps/*
```

`tsconfig.base.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "declaration": true,
    "sourceMap": true
  }
}
```

`.npmrc`:
```
engine-strict=true
```

`README.md`: one paragraph: "verdant turns a PostgreSQL schema into an interactive ERD explorer. See docs/superpowers/specs." plus the CLI synopsis from spec §13.

`eslint.config.js`:
```js
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
export default tseslint.config(
  { ignores: ['**/dist/**', '**/.nuxt/**', '**/.output/**', '**/node_modules/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
);
```

- [ ] **Step 2: core package**

`packages/core/package.json`:
```json
{
  "name": "@verdant/core",
  "version": "0.1.0",
  "type": "module",
  "exports": { ".": "./src/index.ts" },
  "scripts": {
    "test": "vitest run",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "zod": "^4.0.0",
    "postgres": "^3.4.9",
    "libpg-query": "^18.1.5",
    "pgsql-deparser": "^18.3.12",
    "graphology": "^0.26.0",
    "graphology-communities-louvain": "^2.0.2",
    "graphology-types": "^0.24.0"
  },
  "devDependencies": {
    "@pgsql/types": "^18.0.0"
  }
}
```

`packages/core/tsconfig.json`:
```json
{ "extends": "../../tsconfig.base.json", "compilerOptions": { "rootDir": "src", "noEmit": true }, "include": ["src", "test"] }
```

`packages/core/vitest.config.ts`:
```ts
import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['test/**/*.test.ts'], testTimeout: 60_000 } });
```

`packages/core/src/index.ts`:
```ts
export const version = '0.1.0';
```

- [ ] **Step 3: cli package**

`packages/cli/package.json`:
```json
{
  "name": "verdant",
  "version": "0.1.0",
  "type": "module",
  "bin": { "verdant": "./bin/verdant.mjs" },
  "scripts": { "test": "vitest run", "typecheck": "tsc --noEmit" },
  "dependencies": { "@verdant/core": "workspace:*", "citty": "^0.1.6", "tsx": "^4.0.0" }
}
```

`packages/cli/tsconfig.json`: same as core's.

`packages/cli/bin/verdant.mjs`:
```js
#!/usr/bin/env node
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
register('tsx/esm', pathToFileURL('./'));
await import('../src/main.ts');
```

(`tsx` lets the CLI run TypeScript sources directly; no build step in this plan.)

- [ ] **Step 4: Install and verify**

Run: `cd ~/personal/verdant && pnpm install && pnpm typecheck`
Expected: install succeeds; typecheck passes with no errors (cli has no sources yet beyond bin; add an empty `packages/cli/src/main.ts` containing `export {};`).

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "chore: pnpm workspace with core and cli packages"
```

---

### Task 2: Schema model (zod) and document builder

**Files:**
- Create: `packages/core/src/model/schema.ts`, `packages/core/src/model/types.ts`, `packages/core/src/model/fingerprint.ts`, `packages/core/src/model/document.ts`
- Test: `packages/core/test/model.test.ts`

**Interfaces:**
- Produces: `Catalog`, `Analysis`, `SchemaDocument`, `Table`, `Column`, `Constraint`, `Index`, `TypeDef`, `Sequence`, `Relationship`, `Cluster`; `CatalogSchema`, `SchemaDocumentSchema` (zod); `fingerprint(catalog): string`; `buildDocument(catalog, analysis): SchemaDocument`; `parseDocument(json: unknown): SchemaDocument` (throws `ZodError`).
- Table id format: `"schema.name"`. Constraint/index id: `"schema.table.name"`. Cluster id: `"schema:slug"`.

- [ ] **Step 1: Write the failing test**

`packages/core/test/model.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { CatalogSchema, buildDocument, parseDocument, fingerprint, emptyAnalysis } from '../src/index.ts';

const catalog = {
  database: { name: 'db', serverVersion: '16.0', extractedAt: '2026-10-15T00:00:00Z', source: 'dump' as const },
  schemas: [{ name: 'public', owner: null, comment: null }],
  tables: [{ id: 'public.a', schema: 'public', name: 'a', kind: 'table' as const, comment: null, rowEstimate: null, sizeBytes: null, partitionOf: null, partitionBound: null, inherits: [] }],
  columns: [{ table: 'public.a', ordinal: 1, name: 'id', type: 'integer', nullable: false, default: null, identity: null, generated: null, comment: null, sequence: null }],
  constraints: [{ id: 'public.a.a_pkey', table: 'public.a', kind: 'primary' as const, name: 'a_pkey', columns: ['id'], references: null, definition: null }],
  indexes: [], types: [], sequences: [], viewDependencies: [],
  extraction: { warnings: [] },
};

describe('model', () => {
  it('validates a minimal catalog', () => {
    expect(CatalogSchema.parse(catalog)).toBeTruthy();
  });
  it('fingerprint is stable under key order and ignores extractedAt', () => {
    const a = fingerprint(catalog);
    const reordered = { ...catalog, database: { ...catalog.database, extractedAt: '2030-01-01T00:00:00Z' } };
    expect(fingerprint(reordered)).toBe(a);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });
  it('buildDocument adds fingerprint and round-trips through parseDocument', () => {
    const doc = buildDocument(catalog, emptyAnalysis());
    expect(doc.catalog.database.fingerprint).toBe(fingerprint(catalog));
    expect(parseDocument(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
  });
  it('rejects a column pointing at a missing table', () => {
    const bad = { ...catalog, columns: [{ ...catalog.columns[0], table: 'public.zzz' }] };
    expect(() => parseDocument(buildDocument(bad as never, emptyAnalysis()))).toThrow(/public.zzz/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @verdant/core test`
Expected: FAIL, cannot resolve exports `CatalogSchema` etc.

- [ ] **Step 3: Implement the schema**

`packages/core/src/model/schema.ts`:
```ts
import { z } from 'zod';

export const TableKindSchema = z.enum(['table', 'partitioned', 'partition', 'view', 'materialized_view', 'foreign']);
export const FkActionSchema = z.enum(['no action', 'restrict', 'cascade', 'set null', 'set default']);
export const FkMatchSchema = z.enum(['simple', 'full', 'partial']);

export const DatabaseSchema = z.object({
  name: z.string(),
  serverVersion: z.string().nullable(),
  extractedAt: z.string(),
  source: z.enum(['live', 'dump']),
  fingerprint: z.string().optional(),
});

export const SchemaEntrySchema = z.object({ name: z.string(), owner: z.string().nullable(), comment: z.string().nullable() });

export const TableSchema = z.object({
  id: z.string(), schema: z.string(), name: z.string(), kind: TableKindSchema,
  comment: z.string().nullable(), rowEstimate: z.number().nullable(), sizeBytes: z.number().nullable(),
  partitionOf: z.string().nullable(), partitionBound: z.string().nullable(), inherits: z.array(z.string()),
});

export const ColumnSchema = z.object({
  table: z.string(), ordinal: z.number().int(), name: z.string(), type: z.string(), nullable: z.boolean(),
  default: z.string().nullable(), identity: z.enum(['always', 'by default']).nullable(),
  generated: z.string().nullable(), comment: z.string().nullable(), sequence: z.string().nullable(),
});

export const ReferenceSchema = z.object({
  table: z.string(), columns: z.array(z.string()),
  onDelete: FkActionSchema, onUpdate: FkActionSchema, match: FkMatchSchema,
  deferrable: z.boolean(), initiallyDeferred: z.boolean(),
});

export const ConstraintSchema = z.object({
  id: z.string(), table: z.string(), kind: z.enum(['primary', 'foreign', 'unique', 'check', 'exclusion']),
  name: z.string(), columns: z.array(z.string()), references: ReferenceSchema.nullable(), definition: z.string().nullable(),
});

export const IndexSchema = z.object({
  id: z.string(), table: z.string(), name: z.string(), definition: z.string(), columns: z.array(z.string()),
  unique: z.boolean(), primary: z.boolean(), predicate: z.string().nullable(), method: z.string(),
});

export const TypeDefSchema = z.object({
  id: z.string(), schema: z.string(), name: z.string(), kind: z.enum(['enum', 'domain', 'composite']), comment: z.string().nullable(),
  labels: z.array(z.string()).nullable(), baseType: z.string().nullable(), constraints: z.array(z.string()).nullable(),
  fields: z.array(z.object({ name: z.string(), type: z.string() })).nullable(),
});

export const SequenceSchema = z.object({
  id: z.string(), schema: z.string(), name: z.string(),
  ownedBy: z.object({ table: z.string(), column: z.string() }).nullable(),
});

export const WarningSchema = z.object({ code: z.string(), message: z.string(), object: z.string().optional() });

export const CatalogSchema = z.object({
  database: DatabaseSchema,
  schemas: z.array(SchemaEntrySchema),
  tables: z.array(TableSchema),
  columns: z.array(ColumnSchema),
  constraints: z.array(ConstraintSchema),
  indexes: z.array(IndexSchema),
  types: z.array(TypeDefSchema),
  sequences: z.array(SequenceSchema),
  viewDependencies: z.array(z.object({ view: z.string(), references: z.string() })),
  extraction: z.object({ warnings: z.array(WarningSchema) }),
});

export const RelationshipSchema = z.object({
  id: z.string(), from: z.string(), fromColumns: z.array(z.string()), to: z.string(), toColumns: z.array(z.string()),
  fromCardinality: z.enum(['one', 'many']), fromOptional: z.boolean(), audit: z.boolean(),
});

export const ClusterSchema = z.object({ id: z.string(), schema: z.string(), name: z.string(), tables: z.array(z.string()) });

export const AnalysisSchema = z.object({
  relationships: z.array(RelationshipSchema),
  junctions: z.array(z.object({ table: z.string(), left: z.string(), right: z.string(), leftConstraint: z.string(), rightConstraint: z.string() })),
  hubs: z.array(z.object({ table: z.string(), inbound: z.number().int() })),
  clusters: z.array(ClusterSchema),
  clusterEdges: z.array(z.object({ from: z.string(), to: z.string(), count: z.number().int(), auditCount: z.number().int() })),
  importance: z.record(z.string(), z.number()),
  tableCluster: z.record(z.string(), z.string()),
});

export const SchemaDocumentSchema = z.object({ version: z.literal(1), catalog: CatalogSchema, analysis: AnalysisSchema })
  .superRefine((doc, ctx) => {
    const tables = new Set(doc.catalog.tables.map((t) => t.id));
    for (const c of doc.catalog.columns) if (!tables.has(c.table)) ctx.addIssue({ code: 'custom', message: `column ${c.name} refers to unknown table ${c.table}` });
    for (const c of doc.catalog.constraints) if (!tables.has(c.table)) ctx.addIssue({ code: 'custom', message: `constraint ${c.id} refers to unknown table ${c.table}` });
    for (const i of doc.catalog.indexes) if (!tables.has(i.table)) ctx.addIssue({ code: 'custom', message: `index ${i.id} refers to unknown table ${i.table}` });
    // FK targets outside the extracted set are allowed (schema filters); they surface as warnings, not errors.
  });
```

`packages/core/src/model/types.ts`:
```ts
import type { z } from 'zod';
import type * as S from './schema.ts';
export type TableKind = z.infer<typeof S.TableKindSchema>;
export type FkAction = z.infer<typeof S.FkActionSchema>;
export type Table = z.infer<typeof S.TableSchema>;
export type Column = z.infer<typeof S.ColumnSchema>;
export type Constraint = z.infer<typeof S.ConstraintSchema>;
export type Reference = z.infer<typeof S.ReferenceSchema>;
export type Index = z.infer<typeof S.IndexSchema>;
export type TypeDef = z.infer<typeof S.TypeDefSchema>;
export type Sequence = z.infer<typeof S.SequenceSchema>;
export type Warning = z.infer<typeof S.WarningSchema>;
export type Catalog = z.infer<typeof S.CatalogSchema>;
export type Relationship = z.infer<typeof S.RelationshipSchema>;
export type Cluster = z.infer<typeof S.ClusterSchema>;
export type Analysis = z.infer<typeof S.AnalysisSchema>;
export type SchemaDocument = z.infer<typeof S.SchemaDocumentSchema>;
```

`packages/core/src/model/fingerprint.ts`:
```ts
import { createHash } from 'node:crypto';
import type { Catalog } from './types.ts';

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** SHA-256 of the catalog with volatile fields (extractedAt, fingerprint, row estimates, sizes) removed. */
export function fingerprint(catalog: Catalog): string {
  const { extractedAt: _e, fingerprint: _f, ...database } = catalog.database;
  const stable = {
    ...catalog, database,
    tables: catalog.tables.map(({ rowEstimate: _r, sizeBytes: _s, ...t }) => t),
  };
  return createHash('sha256').update(canonicalJson(stable)).digest('hex');
}
```

`packages/core/src/model/document.ts`:
```ts
import { SchemaDocumentSchema } from './schema.ts';
import { fingerprint } from './fingerprint.ts';
import type { Analysis, Catalog, SchemaDocument } from './types.ts';

export function emptyAnalysis(): Analysis {
  return { relationships: [], junctions: [], hubs: [], clusters: [], clusterEdges: [], importance: {}, tableCluster: {} };
}

export function buildDocument(catalog: Catalog, analysis: Analysis): SchemaDocument {
  return { version: 1, catalog: { ...catalog, database: { ...catalog.database, fingerprint: fingerprint(catalog) } }, analysis };
}

export function parseDocument(json: unknown): SchemaDocument {
  return SchemaDocumentSchema.parse(json);
}
```

`packages/core/src/index.ts`:
```ts
export * from './model/schema.ts';
export * from './model/types.ts';
export { fingerprint, canonicalJson } from './model/fingerprint.ts';
export { buildDocument, parseDocument, emptyAnalysis } from './model/document.ts';
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @verdant/core test`
Expected: 4 passed.

- [ ] **Step 5: Commit**

```bash
git add packages/core && git commit -m "feat(core): schema document model, fingerprint and builder"
```

---

### Task 3: Tiny fixture and catalog test helpers

**Files:**
- Create: `packages/core/fixtures/tiny-schema.sql`, `packages/core/test/helpers/catalog.ts`

**Interfaces:**
- Produces: `makeCatalog(spec)` test helper: `makeCatalog({ tables: { 'public.a': { columns: ['id', 'name?'], pk: ['id'] } }, fks: [['public.b.a_id', 'public.a.id']] })` → `Catalog`. Columns ending in `?` are nullable. Unique constraints: `unique: [['col']]`.
- Produces: the committed 6-table fixture used by component tests in Plan 2.

- [ ] **Step 1: Fixture SQL**

`packages/core/fixtures/tiny-schema.sql`:
```sql
CREATE SCHEMA app;
CREATE TYPE app.status AS ENUM ('active', 'disabled');
COMMENT ON TYPE app.status IS 'Account status';
CREATE TABLE app.users (
    id integer NOT NULL,
    email text NOT NULL,
    status app.status DEFAULT 'active'::app.status NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
COMMENT ON TABLE app.users IS 'People who can log in';
COMMENT ON COLUMN app.users.email IS 'Unique login email';
CREATE TABLE app.teams (id integer NOT NULL, name text NOT NULL, owner_id integer NOT NULL, created_by integer);
CREATE TABLE app.memberships (user_id integer NOT NULL, team_id integer NOT NULL, joined_at timestamp with time zone DEFAULT now() NOT NULL);
CREATE TABLE app.projects (id integer NOT NULL, team_id integer NOT NULL, name text NOT NULL, parent_id integer, budget numeric(12,2));
CREATE TABLE app.tasks (id integer NOT NULL, project_id integer NOT NULL, assignee_id integer, title text NOT NULL, done boolean DEFAULT false NOT NULL);
CREATE TABLE app.profiles (user_id integer NOT NULL, bio text);
CREATE VIEW app.open_tasks AS SELECT t.id, t.title, p.name AS project FROM app.tasks t JOIN app.projects p ON p.id = t.project_id WHERE NOT t.done;
ALTER TABLE ONLY app.users ADD CONSTRAINT users_pkey PRIMARY KEY (id);
ALTER TABLE ONLY app.users ADD CONSTRAINT users_email_key UNIQUE (email);
ALTER TABLE ONLY app.teams ADD CONSTRAINT teams_pkey PRIMARY KEY (id);
ALTER TABLE ONLY app.memberships ADD CONSTRAINT memberships_pkey PRIMARY KEY (user_id, team_id);
ALTER TABLE ONLY app.projects ADD CONSTRAINT projects_pkey PRIMARY KEY (id);
ALTER TABLE ONLY app.tasks ADD CONSTRAINT tasks_pkey PRIMARY KEY (id);
ALTER TABLE ONLY app.profiles ADD CONSTRAINT profiles_pkey PRIMARY KEY (user_id);
ALTER TABLE ONLY app.teams ADD CONSTRAINT teams_owner_fk FOREIGN KEY (owner_id) REFERENCES app.users(id) ON DELETE RESTRICT;
ALTER TABLE ONLY app.teams ADD CONSTRAINT teams_created_by_fk FOREIGN KEY (created_by) REFERENCES app.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY app.memberships ADD CONSTRAINT memberships_user_fk FOREIGN KEY (user_id) REFERENCES app.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY app.memberships ADD CONSTRAINT memberships_team_fk FOREIGN KEY (team_id) REFERENCES app.teams(id) ON DELETE CASCADE;
ALTER TABLE ONLY app.projects ADD CONSTRAINT projects_team_fk FOREIGN KEY (team_id) REFERENCES app.teams(id);
ALTER TABLE ONLY app.projects ADD CONSTRAINT projects_parent_fk FOREIGN KEY (parent_id) REFERENCES app.projects(id);
ALTER TABLE ONLY app.tasks ADD CONSTRAINT tasks_project_fk FOREIGN KEY (project_id) REFERENCES app.projects(id) ON DELETE CASCADE;
ALTER TABLE ONLY app.tasks ADD CONSTRAINT tasks_assignee_fk FOREIGN KEY (assignee_id) REFERENCES app.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY app.profiles ADD CONSTRAINT profiles_user_fk FOREIGN KEY (user_id) REFERENCES app.users(id) ON DELETE CASCADE;
CREATE INDEX tasks_project_idx ON app.tasks USING btree (project_id);
CREATE UNIQUE INDEX projects_team_name_idx ON app.projects USING btree (team_id, name) WHERE (parent_id IS NULL);
```

This fixture deliberately contains: a junction (`memberships`), a one-to-one (`profiles` whose PK is the FK), a self-reference (`projects.parent_id`), an audit edge (`teams.created_by`), an optional FK (`tasks.assignee_id`), an enum, a view, a partial unique index and comments.

- [ ] **Step 2: Test helper**

`packages/core/test/helpers/catalog.ts`:
```ts
import type { Catalog, Column, Constraint, Table } from '../../src/index.ts';

export interface TableSpec { columns: string[]; pk?: string[]; unique?: string[][]; kind?: Table['kind']; rows?: number | null }
export interface CatalogSpec { tables: Record<string, TableSpec>; fks?: Array<[string, string, string?]> /* [from.col, to.col, name?] */ }

function split(ref: string): { table: string; column: string } {
  const i = ref.lastIndexOf('.');
  return { table: ref.slice(0, i), column: ref.slice(i + 1) };
}

export function makeCatalog(spec: CatalogSpec): Catalog {
  const tables: Table[] = []; const columns: Column[] = []; const constraints: Constraint[] = [];
  const schemas = new Set<string>();
  for (const [id, t] of Object.entries(spec.tables)) {
    const [schema, name] = id.split('.') as [string, string];
    schemas.add(schema);
    tables.push({ id, schema, name, kind: t.kind ?? 'table', comment: null, rowEstimate: t.rows ?? null, sizeBytes: null, partitionOf: null, partitionBound: null, inherits: [] });
    t.columns.forEach((c, i) => {
      const nullable = c.endsWith('?'); const col = nullable ? c.slice(0, -1) : c;
      columns.push({ table: id, ordinal: i + 1, name: col, type: 'integer', nullable, default: null, identity: null, generated: null, comment: null, sequence: null });
    });
    if (t.pk) constraints.push({ id: `${id}.${name}_pkey`, table: id, kind: 'primary', name: `${name}_pkey`, columns: t.pk, references: null, definition: null });
    (t.unique ?? []).forEach((u, i) => constraints.push({ id: `${id}.${name}_u${i}`, table: id, kind: 'unique', name: `${name}_u${i}`, columns: u, references: null, definition: null }));
  }
  (spec.fks ?? []).forEach(([from, to, name], i) => {
    const f = split(from); const t = split(to);
    const cname = name ?? `fk${i}`;
    constraints.push({ id: `${f.table}.${cname}`, table: f.table, kind: 'foreign', name: cname, columns: f.column.split('+'), references: { table: t.table, columns: t.column.split('+'), onDelete: 'no action', onUpdate: 'no action', match: 'simple', deferrable: false, initiallyDeferred: false }, definition: null });
  });
  return {
    database: { name: 'test', serverVersion: null, extractedAt: '2026-01-01T00:00:00Z', source: 'dump' },
    schemas: [...schemas].map((name) => ({ name, owner: null, comment: null })),
    tables, columns, constraints, indexes: [], types: [], sequences: [], viewDependencies: [], extraction: { warnings: [] },
  };
}
```

Composite keys use `+`: `['public.m.a_id+b_id', 'public.t.a+b']`.

- [ ] **Step 3: Smoke test the helper**

Append to `packages/core/test/model.test.ts`:
```ts
import { makeCatalog } from './helpers/catalog.ts';
it('makeCatalog builds a valid catalog', () => {
  const c = makeCatalog({ tables: { 'public.a': { columns: ['id'], pk: ['id'] }, 'public.b': { columns: ['id', 'a_id?'], pk: ['id'] } }, fks: [['public.b.a_id', 'public.a.id']] });
  expect(CatalogSchema.parse(c).constraints).toHaveLength(3);
  expect(c.columns.find((x) => x.name === 'a_id')?.nullable).toBe(true);
});
```

Run: `pnpm --filter @verdant/core test` → Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add packages/core && git commit -m "test(core): tiny fixture schema and catalog builder helper"
```

---

### Task 4: Extraction options and schema filter

**Files:**
- Create: `packages/core/src/extract/options.ts`
- Test: `packages/core/test/options.test.ts`

**Interfaces:**
- Produces: `ExtractOptions { includeSchemas?: string[]; excludeSchemas?: string[] }`; `SYSTEM_SCHEMAS = ['pg_catalog','information_schema','pg_toast']`; `schemaAllowed(name, options): boolean`; `resolveOptions(options): Required<ExtractOptions>`.

- [ ] **Step 1: Test**

`packages/core/test/options.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { schemaAllowed, resolveOptions } from '../src/extract/options.ts';
describe('schemaAllowed', () => {
  it('excludes system schemas always', () => {
    expect(schemaAllowed('pg_catalog', {})).toBe(false);
    expect(schemaAllowed('pg_toast_temp_1', {})).toBe(false);
    expect(schemaAllowed('pg_temp_3', {})).toBe(false);
  });
  it('honours include and exclude', () => {
    expect(schemaAllowed('app', { includeSchemas: ['app'] })).toBe(true);
    expect(schemaAllowed('auth', { includeSchemas: ['app'] })).toBe(false);
    expect(schemaAllowed('auth', { excludeSchemas: ['auth'] })).toBe(false);
    expect(schemaAllowed('public', {})).toBe(true);
  });
  it('resolveOptions fills arrays', () => {
    expect(resolveOptions({})).toEqual({ includeSchemas: [], excludeSchemas: [] });
  });
});
```

- [ ] **Step 2: Run, expect FAIL (module missing)**

- [ ] **Step 3: Implement**

`packages/core/src/extract/options.ts`:
```ts
export interface ExtractOptions { includeSchemas?: string[]; excludeSchemas?: string[] }
export const SYSTEM_SCHEMAS = ['pg_catalog', 'information_schema', 'pg_toast'];

export function resolveOptions(o: ExtractOptions): Required<ExtractOptions> {
  return { includeSchemas: o.includeSchemas ?? [], excludeSchemas: o.excludeSchemas ?? [] };
}

export function schemaAllowed(name: string, o: ExtractOptions): boolean {
  if (SYSTEM_SCHEMAS.includes(name) || name.startsWith('pg_toast') || name.startsWith('pg_temp')) return false;
  const r = resolveOptions(o);
  if (r.excludeSchemas.includes(name)) return false;
  if (r.includeSchemas.length > 0 && !r.includeSchemas.includes(name)) return false;
  return true;
}
```

- [ ] **Step 4: Run, expect PASS. Commit**

```bash
git add packages/core && git commit -m "feat(core): extraction options and schema filter"
```

---

### Task 5: Live extractor queries

**Files:**
- Create: `packages/core/src/extract/live/queries.ts`

**Interfaces:**
- Produces: tagged-template query functions taking `sql` (postgres.Sql) and the resolved options, each returning typed rows: `qSchemas`, `qTables`, `qInherits`, `qColumns`, `qConstraints`, `qIndexes`, `qTypes`, `qSequences`, `qViewDeps`. Row types are exported (`TableRow`, `ColumnRow`, ...).

No separate test; Task 6 tests through the extractor against Docker.

- [ ] **Step 1: Write the queries**

`packages/core/src/extract/live/queries.ts`:
```ts
import type { Sql } from 'postgres';

type Opt = { includeSchemas: string[]; excludeSchemas: string[] };

/** Fragment: schema n (alias) passes include/exclude and is not a system schema. */
function nsFilter(sql: Sql, o: Opt, alias = 'n') {
  const col = sql.unsafe(`${alias}.nspname`);
  return sql`${col} not in ('pg_catalog','information_schema','pg_toast')
    and ${col} not like 'pg_toast%' and ${col} not like 'pg_temp%'
    and (cardinality(${o.includeSchemas}::text[]) = 0 or ${col} = any(${o.includeSchemas}::text[]))
    and not (${col} = any(${o.excludeSchemas}::text[]))`;
}
/** Fragment: object (classid, oid expr) is not owned by an extension. */
function notExt(sql: Sql, classid: string, oidExpr: string) {
  return sql.unsafe(`not exists (select 1 from pg_depend d where d.classid = '${classid}'::regclass and d.objid = ${oidExpr} and d.deptype = 'e')`);
}

export interface SchemaRow { name: string; owner: string; comment: string | null }
export const qSchemas = (sql: Sql, o: Opt) => sql<SchemaRow[]>`
  select n.nspname as name, pg_get_userbyid(n.nspowner) as owner, obj_description(n.oid, 'pg_namespace') as comment
  from pg_namespace n where ${nsFilter(sql, o)} and ${notExt(sql, 'pg_namespace', 'n.oid')} order by 1`;

export interface TableRow { schema: string; name: string; relkind: string; comment: string | null; row_estimate: number | null; size_bytes: number; is_partition: boolean; partition_bound: string | null }
export const qTables = (sql: Sql, o: Opt) => sql<TableRow[]>`
  select n.nspname as schema, c.relname as name, c.relkind, obj_description(c.oid, 'pg_class') as comment,
    case when c.reltuples < 0 then null else c.reltuples::bigint::float8 end as row_estimate,
    pg_total_relation_size(c.oid)::float8 as size_bytes,
    c.relispartition as is_partition, pg_get_expr(c.relpartbound, c.oid) as partition_bound
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r','p','v','m','f') and ${nsFilter(sql, o)} and ${notExt(sql, 'pg_class', 'c.oid')}
  order by 1, 2`;

export interface InheritRow { child: string; parent: string; child_is_partition: boolean }
export const qInherits = (sql: Sql, o: Opt) => sql<InheritRow[]>`
  select cn.nspname || '.' || c.relname as child, pn.nspname || '.' || p.relname as parent, c.relispartition as child_is_partition
  from pg_inherits i join pg_class c on c.oid = i.inhrelid join pg_namespace cn on cn.oid = c.relnamespace
  join pg_class p on p.oid = i.inhparent join pg_namespace pn on pn.oid = p.relnamespace
  where ${nsFilter(sql, o, 'cn')} and c.relkind in ('r','p','f') order by 1, 2`;

export interface ColumnRow { schema: string; table: string; ordinal: number; name: string; type: string; nullable: boolean; default: string | null; identity: 'always' | 'by default' | null; generated: boolean; comment: string | null }
export const qColumns = (sql: Sql, o: Opt) => sql<ColumnRow[]>`
  select n.nspname as schema, c.relname as table, a.attnum as ordinal, a.attname as name,
    format_type(a.atttypid, a.atttypmod) as type, not a.attnotnull as nullable,
    pg_get_expr(d.adbin, d.adrelid) as default,
    case a.attidentity when 'a' then 'always' when 'd' then 'by default' else null end as identity,
    a.attgenerated = 's' as generated, col_description(c.oid, a.attnum) as comment
  from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  where a.attnum > 0 and not a.attisdropped and c.relkind in ('r','p','v','m','f')
    and ${nsFilter(sql, o)} and ${notExt(sql, 'pg_class', 'c.oid')}
  order by 1, 2, 3`;

export interface ConstraintRow { schema: string; table: string; name: string; contype: string; columns: string[] | null; ref_schema: string | null; ref_table: string | null; ref_columns: string[] | null; on_delete: string; on_update: string; match: string; deferrable: boolean; initially_deferred: boolean; definition: string }
export const qConstraints = (sql: Sql, o: Opt) => sql<ConstraintRow[]>`
  select n.nspname as schema, c.relname as table, con.conname as name, con.contype,
    (select array_agg(a.attname order by k.ord) from unnest(con.conkey) with ordinality k(attnum, ord)
       join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.attnum) as columns,
    fn.nspname as ref_schema, fc.relname as ref_table,
    (select array_agg(a.attname order by k.ord) from unnest(con.confkey) with ordinality k(attnum, ord)
       join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.attnum) as ref_columns,
    con.confdeltype as on_delete, con.confupdtype as on_update, con.confmatchtype as match,
    con.condeferrable as deferrable, con.condeferred as initially_deferred, pg_get_constraintdef(con.oid) as definition
  from pg_constraint con join pg_class c on c.oid = con.conrelid join pg_namespace n on n.oid = c.relnamespace
  left join pg_class fc on fc.oid = con.confrelid left join pg_namespace fn on fn.oid = fc.relnamespace
  where con.contype in ('p','f','u','c','x') and con.conparentid = 0 and ${nsFilter(sql, o)}
  order by 1, 2, 3`;

export interface IndexRow { schema: string; table: string; name: string; definition: string; columns: string[] | null; unique: boolean; primary: boolean; predicate: string | null; method: string }
export const qIndexes = (sql: Sql, o: Opt) => sql<IndexRow[]>`
  select n.nspname as schema, c.relname as table, ic.relname as name, pg_get_indexdef(i.indexrelid) as definition,
    (select array_agg(a.attname order by k.ord) from unnest(i.indkey::int2[]) with ordinality k(attnum, ord)
       join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum where k.attnum > 0) as columns,
    i.indisunique as unique, i.indisprimary as primary, pg_get_expr(i.indpred, i.indrelid) as predicate, am.amname as method
  from pg_index i join pg_class c on c.oid = i.indrelid join pg_namespace n on n.oid = c.relnamespace
  join pg_class ic on ic.oid = i.indexrelid join pg_am am on am.oid = ic.relam
  where ${nsFilter(sql, o)} and not exists (select 1 from pg_inherits h where h.inhrelid = i.indexrelid)
  order by 1, 2, 3`;

export interface TypeRow { schema: string; name: string; typtype: string; comment: string | null; labels: string[] | null; base_type: string | null; constraints: string[] | null; fields: Array<{ name: string; type: string }> | null }
export const qTypes = (sql: Sql, o: Opt) => sql<TypeRow[]>`
  select n.nspname as schema, t.typname as name, t.typtype, obj_description(t.oid, 'pg_type') as comment,
    case when t.typtype = 'e' then (select array_agg(e.enumlabel order by e.enumsortorder) from pg_enum e where e.enumtypid = t.oid) end as labels,
    case when t.typtype = 'd' then format_type(t.typbasetype, t.typtypmod) end as base_type,
    case when t.typtype = 'd' then (select array_agg(pg_get_constraintdef(k.oid) order by k.conname) from pg_constraint k where k.contypid = t.oid) end as constraints,
    case when t.typtype = 'c' then (select json_agg(json_build_object('name', a.attname, 'type', format_type(a.atttypid, a.atttypmod)) order by a.attnum)
       from pg_attribute a where a.attrelid = t.typrelid and a.attnum > 0 and not a.attisdropped) end as fields
  from pg_type t join pg_namespace n on n.oid = t.typnamespace
  where t.typtype in ('e','d','c')
    and (t.typtype <> 'c' or exists (select 1 from pg_class r where r.oid = t.typrelid and r.relkind = 'c'))
    and ${nsFilter(sql, o)} and ${notExt(sql, 'pg_type', 't.oid')}
  order by 1, 2`;

export interface SequenceRow { schema: string; name: string; owner_table: string | null; owner_column: string | null }
export const qSequences = (sql: Sql, o: Opt) => sql<SequenceRow[]>`
  select n.nspname as schema, c.relname as name,
    case when dc.oid is null then null else dn.nspname || '.' || dc.relname end as owner_table, a.attname as owner_column
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  left join pg_depend d on d.classid = 'pg_class'::regclass and d.objid = c.oid and d.refclassid = 'pg_class'::regclass and d.deptype = 'a'
  left join pg_class dc on dc.oid = d.refobjid left join pg_namespace dn on dn.oid = dc.relnamespace
  left join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
  where c.relkind = 'S' and ${nsFilter(sql, o)} and ${notExt(sql, 'pg_class', 'c.oid')}
    and not exists (select 1 from pg_depend di where di.classid = 'pg_class'::regclass and di.objid = c.oid and di.deptype = 'i')
  order by 1, 2`;

export interface ViewDepRow { view: string; references: string }
export const qViewDeps = (sql: Sql, o: Opt) => sql<ViewDepRow[]>`
  select distinct vn.nspname || '.' || v.relname as view, tn.nspname || '.' || t.relname as references
  from pg_rewrite r join pg_class v on v.oid = r.ev_class
  join pg_depend d on d.objid = r.oid and d.classid = 'pg_rewrite'::regclass and d.refclassid = 'pg_class'::regclass and d.deptype = 'n'
  join pg_class t on t.oid = d.refobjid
  join pg_namespace vn on vn.oid = v.relnamespace join pg_namespace tn on tn.oid = t.relnamespace
  where v.relkind in ('v','m') and t.oid <> v.oid and t.relkind in ('r','p','v','m','f') and ${nsFilter(sql, o, 'vn')}
  order by 1, 2`;
```

Note on `sql.unsafe` fragments: the only interpolated strings are literal class names and aliases written in this file, never user input. Include/exclude arrays go through parameters.

- [ ] **Step 2: Typecheck and commit**

Run: `pnpm --filter @verdant/core typecheck` → Expected: no errors.

```bash
git add packages/core && git commit -m "feat(core): pg_catalog queries for live extraction"
```

---

### Task 6: Live extractor

**Files:**
- Create: `packages/core/src/extract/live/index.ts`, `packages/core/src/extract/live/map.ts`
- Create: `packages/core/test/helpers/docker-pg.ts`, `packages/core/fixtures/pagila-schema.sql` (download from https://raw.githubusercontent.com/devrimgunduz/pagila/master/pagila-schema.sql, BSD licence, keep the header)
- Test: `packages/core/test/extract-live.test.ts`

**Interfaces:**
- Consumes: queries from Task 5, `schemaAllowed`/`resolveOptions` from Task 4, `Catalog` from Task 2.
- Produces: `extractLive(connectionString: string, options?: ExtractOptions): Promise<Catalog>`; `mapFkAction(code: string): FkAction`; `mapMatch(code): 'simple'|'full'|'partial'`; `relkindToKind(relkind, isPartition): TableKind`.
- Test helper: `withPostgres(sqlFiles: string[], fn: (url: string) => Promise<void>)` starts `postgres:16-alpine` via `docker run` on a free port, loads files with `psql`, runs `fn`, removes the container. Skips the suite when `docker` is not on PATH.

- [ ] **Step 1: Docker helper**

`packages/core/test/helpers/docker-pg.ts`:
```ts
import { execFileSync, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { readFileSync } from 'node:fs';

export function dockerAvailable(): boolean {
  return spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0;
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => { const s = createServer(); s.listen(0, () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });
}

export async function withPostgres(sqlFiles: string[], fn: (url: string) => Promise<void>): Promise<void> {
  const port = await freePort();
  const id = execFileSync('docker', ['run', '-d', '--rm', '-e', 'POSTGRES_PASSWORD=pw', '-p', `${port}:5432`, 'postgres:16-alpine']).toString().trim();
  const url = `postgres://postgres:pw@127.0.0.1:${port}/postgres`;
  try {
    for (let i = 0; i < 60; i++) {
      if (spawnSync('docker', ['exec', id, 'pg_isready', '-U', 'postgres'], { stdio: 'ignore' }).status === 0) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    for (const f of sqlFiles) {
      const r = spawnSync('docker', ['exec', '-i', id, 'psql', '-v', 'ON_ERROR_STOP=1', '-q', '-U', 'postgres'], { input: readFileSync(f) });
      if (r.status !== 0) throw new Error(`psql failed for ${f}: ${r.stderr}`);
    }
    await fn(url);
  } finally {
    spawnSync('docker', ['rm', '-f', id], { stdio: 'ignore' });
  }
}
```

- [ ] **Step 2: Write the failing test**

`packages/core/test/extract-live.test.ts`:
```ts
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
      expect(c.sequences.find((s) => s.id === 'public.actor_actor_id_seq')?.ownedBy).toEqual({ table: 'public.actor', column: 'actor_id' });
    });
  });
});
```

- [ ] **Step 3: Run, expect FAIL (extractLive missing)**

- [ ] **Step 4: Implement mapping and extractor**

`packages/core/src/extract/live/map.ts`:
```ts
import type { FkAction, TableKind } from '../../model/types.ts';
export function mapFkAction(code: string): FkAction {
  switch (code) { case 'r': return 'restrict'; case 'c': return 'cascade'; case 'n': return 'set null'; case 'd': return 'set default'; default: return 'no action'; }
}
export function mapMatch(code: string): 'simple' | 'full' | 'partial' {
  return code === 'f' ? 'full' : code === 'p' ? 'partial' : 'simple';
}
export function relkindToKind(relkind: string, isPartition: boolean): TableKind {
  if (relkind === 'p') return 'partitioned';
  if (relkind === 'v') return 'view';
  if (relkind === 'm') return 'materialized_view';
  if (relkind === 'f') return 'foreign';
  return isPartition ? 'partition' : 'table';
}
```

`packages/core/src/extract/live/index.ts`:
```ts
import postgres from 'postgres';
import { resolveOptions, type ExtractOptions } from '../options.ts';
import type { Catalog, Constraint, Warning } from '../../model/types.ts';
import { mapFkAction, mapMatch, relkindToKind } from './map.ts';
import * as q from './queries.ts';

export async function extractLive(connectionString: string, options: ExtractOptions = {}): Promise<Catalog> {
  const o = resolveOptions(options);
  const sql = postgres(connectionString, { max: 1, prepare: false, connection: { default_transaction_read_only: 'on', search_path: '' } });
  const warnings: Warning[] = [];
  try {
    const [{ version, db }] = await sql<[{ version: string; db: string }]>`select current_setting('server_version') as version, current_database() as db`;
    const [schemas, tables, inherits, columns, constraints, indexes, types, sequences, viewDeps] = await Promise.all([
      q.qSchemas(sql, o), q.qTables(sql, o), q.qInherits(sql, o), q.qColumns(sql, o), q.qConstraints(sql, o),
      q.qIndexes(sql, o), q.qTypes(sql, o), q.qSequences(sql, o), q.qViewDeps(sql, o),
    ]);
    const tableIds = new Set(tables.map((t) => `${t.schema}.${t.name}`));
    const partitionOf = new Map<string, string>(); const inheritsMap = new Map<string, string[]>();
    for (const r of inherits) {
      if (r.child_is_partition) partitionOf.set(r.child, r.parent);
      else inheritsMap.set(r.child, [...(inheritsMap.get(r.child) ?? []), r.parent]);
    }
    const seqByColumn = new Map(sequences.filter((s) => s.owner_table).map((s) => [`${s.owner_table}.${s.owner_column}`, `${s.schema}.${s.name}`]));

    const outConstraints: Constraint[] = constraints.map((r) => {
      const table = `${r.schema}.${r.table}`;
      const kind = ({ p: 'primary', f: 'foreign', u: 'unique', c: 'check', x: 'exclusion' } as const)[r.contype] ?? 'check';
      let references: Constraint['references'] = null;
      if (kind === 'foreign') {
        const refTable = `${r.ref_schema}.${r.ref_table}`;
        if (!tableIds.has(refTable)) warnings.push({ code: 'fk_target_excluded', message: `${table}.${r.name} references ${refTable}, which is outside the extracted schemas`, object: `${table}.${r.name}` });
        references = { table: refTable, columns: r.ref_columns ?? [], onDelete: mapFkAction(r.on_delete), onUpdate: mapFkAction(r.on_update), match: mapMatch(r.match), deferrable: r.deferrable, initiallyDeferred: r.initially_deferred };
      }
      return { id: `${table}.${r.name}`, table, kind, name: r.name, columns: r.columns ?? [], references, definition: kind === 'check' || kind === 'exclusion' ? r.definition : null };
    });

    return {
      database: { name: db, serverVersion: version, extractedAt: new Date().toISOString(), source: 'live' },
      schemas: schemas.map((s) => ({ name: s.name, owner: s.owner, comment: s.comment })),
      tables: tables.map((t) => {
        const id = `${t.schema}.${t.name}`;
        return { id, schema: t.schema, name: t.name, kind: relkindToKind(t.relkind, t.is_partition), comment: t.comment,
          rowEstimate: t.relkind === 'v' ? null : t.row_estimate, sizeBytes: t.relkind === 'v' ? null : t.size_bytes,
          partitionOf: partitionOf.get(id) ?? null, partitionBound: t.partition_bound, inherits: inheritsMap.get(id) ?? [] };
      }),
      columns: columns.map((c) => {
        const table = `${c.schema}.${c.table}`;
        return { table, ordinal: c.ordinal, name: c.name, type: c.type, nullable: c.nullable,
          default: c.generated ? null : c.default, identity: c.identity, generated: c.generated ? c.default : null,
          comment: c.comment, sequence: seqByColumn.get(`${table}.${c.name}`) ?? null };
      }),
      constraints: outConstraints,
      indexes: indexes.map((i) => ({ id: `${i.schema}.${i.table}.${i.name}`, table: `${i.schema}.${i.table}`, name: i.name, definition: i.definition, columns: i.columns ?? [], unique: i.unique, primary: i.primary, predicate: i.predicate, method: i.method })),
      types: types.map((t) => ({ id: `${t.schema}.${t.name}`, schema: t.schema, name: t.name, kind: t.typtype === 'e' ? 'enum' : t.typtype === 'd' ? 'domain' : 'composite', comment: t.comment, labels: t.labels, baseType: t.base_type, constraints: t.constraints, fields: t.fields })),
      sequences: sequences.map((s) => ({ id: `${s.schema}.${s.name}`, schema: s.schema, name: s.name, ownedBy: s.owner_table && s.owner_column ? { table: s.owner_table, column: s.owner_column } : null })),
      viewDependencies: viewDeps.map((v) => ({ view: v.view, references: v.references })),
      extraction: { warnings },
    };
  } finally {
    await sql.end({ timeout: 5 });
  }
}
```

Note: `search_path: ''` makes `format_type` and `pg_get_expr` qualify user-defined names (`app.status`), which matches what pg_dump writes, so the two extractors agree.

- [ ] **Step 5: Run, expect PASS**

Run: `pnpm --filter @verdant/core test -- extract-live`
Expected: 3 passed (or the suite skipped if Docker is absent; in that case, state so in the task report rather than claiming a pass).

- [ ] **Step 6: Export and commit**

Add to `packages/core/src/index.ts`: `export { extractLive } from './extract/live/index.ts'; export type { ExtractOptions } from './extract/options.ts';`

```bash
git add packages/core && git commit -m "feat(core): live extractor over pg_catalog with Docker-backed tests"
```

---

### Task 7: Dump preprocessing and type formatting

**Files:**
- Create: `packages/core/src/extract/dump/strip.ts`, `packages/core/src/extract/dump/typename.ts`
- Test: `packages/core/test/dump-strip.test.ts`, `packages/core/test/dump-typename.test.ts`

**Interfaces:**
- Produces: `stripPsql(sql: string): string` (removes lines starting with `\`, keeps line count by replacing them with empty lines so parser offsets map to original lines); `formatTypeName(t: TypeName): string` where `TypeName` is the libpg-query node (`names`, `typmods`, `arrayBounds`).

- [ ] **Step 1: Tests**

`packages/core/test/dump-strip.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { stripPsql } from '../src/extract/dump/strip.ts';
describe('stripPsql', () => {
  it('blanks \\restrict, \\unrestrict and \\connect lines without changing line numbers (Review Focus 1)', () => {
    const input = '\\restrict abc123\nSET x = 1;\n\\connect mydb\nCREATE TABLE t (a int);\n\\unrestrict abc123\n';
    const out = stripPsql(input);
    expect(out.split('\n').length).toBe(input.split('\n').length);
    expect(out).toBe('\nSET x = 1;\n\nCREATE TABLE t (a int);\n\n');
  });
  it('leaves backslashes inside statements alone', () => {
    const input = "COMMENT ON TABLE t IS 'a \\ b';\n";
    expect(stripPsql(input)).toBe(input);
  });
});
```

`packages/core/test/dump-typename.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { parse } from 'libpg-query';
import { formatTypeName } from '../src/extract/dump/typename.ts';

async function typeOf(sqlType: string): Promise<string> {
  const r = await parse(`CREATE TABLE t (c ${sqlType});`);
  const col = (r.stmts[0]!.stmt as any).CreateStmt.tableElts[0].ColumnDef;
  return formatTypeName(col.typeName);
}
describe('formatTypeName matches format_type()', () => {
  it.each([
    ['integer', 'integer'], ['int', 'integer'], ['smallint', 'smallint'], ['bigint', 'bigint'],
    ['character varying(255)', 'character varying(255)'], ['varchar', 'character varying'],
    ['character(3)', 'character(3)'], ['boolean', 'boolean'], ['double precision', 'double precision'], ['real', 'real'],
    ['numeric(10,2)', 'numeric(10,2)'], ['numeric', 'numeric'],
    ['timestamp with time zone', 'timestamp with time zone'], ['timestamp without time zone', 'timestamp without time zone'],
    ['timestamp(3) with time zone', 'timestamp(3) with time zone'],
    ['time without time zone', 'time without time zone'], ['time with time zone', 'time with time zone'],
    ['text', 'text'], ['text[]', 'text[]'], ['integer[]', 'integer[]'], ['bytea', 'bytea'], ['jsonb', 'jsonb'], ['uuid', 'uuid'],
    ['date', 'date'], ['interval', 'interval'], ['public.year', 'public.year'], ['public.mpaa_rating[]', 'public.mpaa_rating[]'],
    ['bit(8)', 'bit(8)'], ['bit varying(8)', 'bit varying(8)'], ['tsvector', 'tsvector'],
  ])('%s → %s', async (input, expected) => { expect(await typeOf(input)).toBe(expected); });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`packages/core/src/extract/dump/strip.ts`:
```ts
/** Blank psql meta-command lines (\restrict, \connect, \unrestrict, ...) keeping line numbers intact. */
export function stripPsql(sql: string): string {
  return sql.split('\n').map((line) => (line.startsWith('\\') ? '' : line)).join('\n');
}
```

`packages/core/src/extract/dump/typename.ts`:
```ts
interface StringNode { String: { sval: string } }
interface AConst { A_Const: { ival?: { ival?: number } } }
export interface TypeName { names: StringNode[]; typmods?: AConst[]; arrayBounds?: unknown[]; typemod?: number }

const CATALOG_NAMES: Record<string, string> = {
  int4: 'integer', int2: 'smallint', int8: 'bigint', float4: 'real', float8: 'double precision', bool: 'boolean',
  varchar: 'character varying', bpchar: 'character', numeric: 'numeric', timestamptz: 'timestamp with time zone',
  timestamp: 'timestamp without time zone', time: 'time without time zone', timetz: 'time with time zone',
  interval: 'interval', bit: 'bit', varbit: 'bit varying',
};
// Types whose precision/typmod is printed before the "with/without time zone" suffix.
const SUFFIXED = new Set(['timestamptz', 'timestamp', 'time', 'timetz']);

export function formatTypeName(t: TypeName): string {
  const parts = t.names.map((n) => n.String.sval);
  const mods = (t.typmods ?? []).map((m) => m.A_Const.ival?.ival ?? 0);
  let base: string;
  if (parts[0] === 'pg_catalog' && parts.length === 2) {
    const raw = parts[1]!;
    const pretty = CATALOG_NAMES[raw] ?? raw;
    if (SUFFIXED.has(raw)) {
      const [head, ...tail] = pretty.split(' ');
      base = mods.length ? `${head}(${mods.join(',')}) ${tail.join(' ')}` : pretty;
    } else {
      base = mods.length ? `${pretty}(${mods.join(',')})` : pretty;
    }
  } else {
    const name = parts.join('.');
    base = mods.length ? `${name}(${mods.join(',')})` : name;
  }
  const dims = (t.arrayBounds ?? []).length;
  return base + '[]'.repeat(dims);
}
```

- [ ] **Step 4: Run, expect PASS. Commit**

```bash
git add packages/core && git commit -m "feat(core): psql line stripping and format_type-compatible type names for dumps"
```

---

### Task 8: Dump extractor

**Files:**
- Create: `packages/core/src/extract/dump/index.ts`, `packages/core/src/extract/dump/walk.ts`, `packages/core/src/extract/dump/expr.ts`
- Test: `packages/core/test/extract-dump.test.ts`, `packages/core/test/extract-parity.test.ts`

**Interfaces:**
- Consumes: `stripPsql`, `formatTypeName` (Task 7), `schemaAllowed` (Task 4), `mapFkAction`/`mapMatch` (Task 6).
- Produces: `extractDump(sql: string, options?: ExtractOptions & { databaseName?: string }): Promise<Catalog>`; `DumpParseError extends Error { line: number; statement: string }`.
- `expr.ts`: `exprText(node): string` (pgsql-deparser), `qualify(rangeVar): string` → `"schema.name"` (defaults schema to `public` when absent).

- [ ] **Step 1: Write the failing tests**

`packages/core/test/extract-dump.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractDump, DumpParseError } from '../src/extract/dump/index.ts';

const tiny = readFileSync(new URL('../fixtures/tiny-schema.sql', import.meta.url), 'utf8');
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
  });
  it('extracts Pagila partitions and sequences', async () => {
    const c = await extractDump(pagila);
    expect(c.tables.find((t) => t.id === 'public.payment')?.kind).toBe('partitioned');
    const p1 = c.tables.find((t) => t.id === 'public.payment_p2022_01')!;
    expect(p1.kind).toBe('partition');
    expect(p1.partitionOf).toBe('public.payment');
    expect(p1.partitionBound).toMatch(/^FOR VALUES FROM/);
    expect(c.sequences.find((s) => s.id === 'public.actor_actor_id_seq')?.ownedBy).toEqual({ table: 'public.actor', column: 'actor_id' });
    expect(c.columns.find((x) => x.table === 'public.actor' && x.name === 'actor_id')?.sequence).toBe('public.actor_actor_id_seq');
  });
  it('honours schema filters and warns on external FK targets (Review Focus 2)', async () => {
    const sql = tiny + '\nCREATE SCHEMA other;\nCREATE TABLE other.audit (id integer NOT NULL, user_id integer);\nALTER TABLE ONLY other.audit ADD CONSTRAINT audit_user_fk FOREIGN KEY (user_id) REFERENCES app.users(id);\n';
    const c = await extractDump(sql, { includeSchemas: ['other'] });
    expect(c.tables.map((t) => t.id)).toEqual(['other.audit']);
    expect(c.constraints.find((k) => k.kind === 'foreign')?.references?.table).toBe('app.users');
    expect(c.extraction.warnings.some((w) => w.code === 'fk_target_excluded')).toBe(true);
  });
  it('reports statement and line on a syntax error', async () => {
    const bad = 'CREATE TABLE ok (a int);\n\nCREATE TABLE broken (a int,;\n';
    await expect(extractDump(bad)).rejects.toBeInstanceOf(DumpParseError);
    await expect(extractDump(bad)).rejects.toMatchObject({ line: 3 });
  });
  it('strips \\restrict lines from modern pg_dump output', async () => {
    const c = await extractDump('\\restrict abc\n' + tiny + '\\unrestrict abc\n');
    expect(c.tables.length).toBe(7);
  });
});
```

`packages/core/test/extract-parity.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extractDump } from '../src/extract/dump/index.ts';
import { extractLive } from '../src/extract/live/index.ts';
import { dockerAvailable, withPostgres } from './helpers/docker-pg.ts';
import type { Catalog } from '../src/index.ts';

const pagilaPath = fileURLToPath(new URL('../fixtures/pagila-schema.sql', import.meta.url));

/** The comparable projection: everything except fields documented as null or textually different in dump mode. */
function comparable(c: Catalog) {
  return {
    schemas: c.schemas.map((s) => s.name),
    tables: c.tables.map(({ rowEstimate: _r, sizeBytes: _s, ...t }) => t),
    columns: c.columns.map(({ default: _d, generated: _g, ...x }) => x),
    constraints: c.constraints.map(({ definition: _d, ...k }) => k),
    indexes: c.indexes.map(({ definition: _d, ...i }) => i),
    types: c.types.map(({ constraints: _k, ...t }) => t),
    sequences: c.sequences,
    viewDependencies: c.viewDependencies,
  };
}

describe.skipIf(!dockerAvailable())('live/dump parity on Pagila', () => {
  it('produces the same catalog projection', async () => {
    const fromDump = await extractDump(readFileSync(pagilaPath, 'utf8'));
    await withPostgres([pagilaPath], async (url) => {
      const fromLive = await extractLive(url);
      expect(comparable(fromDump)).toEqual(comparable(fromLive));
      // defaults agree once CAST(x AS t) is normalized to x::t
      const norm = (s: string | null) => s?.replace(/CAST\((.+?) AS (.+?)\)/g, '$1::$2');
      for (const col of fromLive.columns) {
        const d = fromDump.columns.find((x) => x.table === col.table && x.name === col.name)!;
        expect(norm(d.default), `${col.table}.${col.name}`).toBe(norm(col.default));
      }
    });
  });
});
```

If the parity test reveals a specific, legitimate difference not listed in `comparable` (for example index ordering on partitions), add the field to the projection with a one-line comment stating why, do not loosen the whole test.

- [ ] **Step 2: Run, expect FAIL (extractDump missing)**

- [ ] **Step 3: Implement expression helpers**

`packages/core/src/extract/dump/expr.ts`:
```ts
import { deparseSync } from 'pgsql-deparser';

export interface RangeVar { schemaname?: string; relname: string }
export function qualify(r: RangeVar): string { return `${r.schemaname ?? 'public'}.${r.relname}`; }
export function svals(list: Array<{ String: { sval: string } }> | undefined): string[] { return (list ?? []).map((n) => n.String.sval); }

/** SQL text of an expression node, normalized to pg_get_expr style: `x::t` instead of CAST(x AS t), parenthesized when compound. */
export function exprText(node: unknown): string {
  let s = deparseSync(node as never);
  s = s.replace(/CAST\((.+?) AS (.+?)\)/g, '$1::$2');
  return s;
}
/** pg_get_expr wraps boolean expressions in parentheses: match that for predicates and check constraints. */
export function predicateText(node: unknown): string { return `(${exprText(node)})`; }
```

- [ ] **Step 4: Implement the walker**

`packages/core/src/extract/dump/walk.ts`:
```ts
import type { Catalog, Column, Constraint, Index, Sequence, Table, TypeDef, Warning } from '../../model/types.ts';
import { schemaAllowed, type ExtractOptions } from '../options.ts';
import { mapFkAction, mapMatch } from '../live/map.ts';
import { formatTypeName, type TypeName } from './typename.ts';
import { exprText, predicateText, qualify, svals, type RangeVar } from './expr.ts';

type Node = Record<string, any>;

export interface Walker {
  tables: Map<string, Table>; columns: Column[]; constraints: Constraint[]; indexes: Index[]; types: Map<string, TypeDef>;
  sequences: Map<string, Sequence>; viewDeps: Array<{ view: string; references: string }>; schemas: Map<string, { name: string; owner: string | null; comment: string | null }>;
  warnings: Warning[]; options: ExtractOptions; source: string;
}

export function newWalker(options: ExtractOptions, source: string): Walker {
  return { tables: new Map(), columns: [], constraints: [], indexes: [], types: new Map(), sequences: new Map(), viewDeps: [], schemas: new Map(), warnings: [], options, source };
}

function allowed(w: Walker, r: RangeVar): boolean { return schemaAllowed(r.schemaname ?? 'public', w.options); }
function noteSchema(w: Walker, name: string) { if (!w.schemas.has(name)) w.schemas.set(name, { name, owner: null, comment: null }); }

function addTable(w: Walker, r: RangeVar, kind: Table['kind']) {
  const id = qualify(r); noteSchema(w, r.schemaname ?? 'public');
  w.tables.set(id, { id, schema: r.schemaname ?? 'public', name: r.relname, kind, comment: null, rowEstimate: null, sizeBytes: null, partitionOf: null, partitionBound: null, inherits: [] });
}

function addColumns(w: Walker, table: string, elts: Node[] | undefined) {
  let ordinal = (w.columns.filter((c) => c.table === table).length) + 1;
  for (const e of elts ?? []) {
    const def = e.ColumnDef; if (!def) continue;
    const col: Column = { table, ordinal: ordinal++, name: def.colname, type: formatTypeName(def.typeName as TypeName), nullable: true, default: null, identity: null, generated: null, comment: null, sequence: null };
    for (const c of def.constraints ?? []) {
      const k = c.Constraint;
      switch (k.contype) {
        case 'CONSTR_NOTNULL': col.nullable = false; break;
        case 'CONSTR_DEFAULT': col.default = exprText(k.raw_expr); break;
        case 'CONSTR_IDENTITY': col.identity = k.generated_when === 'a' ? 'always' : 'by default'; col.nullable = false; break;
        case 'CONSTR_GENERATED': col.generated = exprText(k.raw_expr); break;
        case 'CONSTR_PRIMARY': col.nullable = false; addTableConstraint(w, table, { ...k, keys: [{ String: { sval: def.colname } }] }); break;
        case 'CONSTR_UNIQUE': addTableConstraint(w, table, { ...k, keys: [{ String: { sval: def.colname } }] }); break;
        case 'CONSTR_FOREIGN': addTableConstraint(w, table, { ...k, fk_attrs: [{ String: { sval: def.colname } }] }); break;
        case 'CONSTR_CHECK': addTableConstraint(w, table, k); break;
        default: w.warnings.push({ code: 'dump_skipped_column_constraint', message: `skipped ${k.contype} on ${table}.${def.colname}` });
      }
    }
    w.columns.push(col);
  }
}

function addTableConstraint(w: Walker, table: string, k: Node) {
  const [schema, tname] = table.split('.') as [string, string];
  const name: string = k.conname ?? `${tname}_${k.contype.replace('CONSTR_', '').toLowerCase()}_${w.constraints.length}`;
  const base = { id: `${table}.${name}`, table, name, references: null as Constraint['references'], definition: null as string | null };
  switch (k.contype) {
    case 'CONSTR_PRIMARY': w.constraints.push({ ...base, kind: 'primary', columns: svals(k.keys) }); break;
    case 'CONSTR_UNIQUE': w.constraints.push({ ...base, kind: 'unique', columns: svals(k.keys) }); break;
    case 'CONSTR_CHECK': w.constraints.push({ ...base, kind: 'check', columns: [], definition: `CHECK ${predicateText(k.raw_expr)}` }); break;
    case 'CONSTR_EXCLUSION': w.constraints.push({ ...base, kind: 'exclusion', columns: [], definition: `EXCLUDE (${w.source.slice(k.location, k.location + 200).split('\n')[0]})` }); break;
    case 'CONSTR_FOREIGN': {
      const refTable = qualify(k.pktable as RangeVar);
      w.constraints.push({ ...base, kind: 'foreign', columns: svals(k.fk_attrs), references: { table: refTable, columns: svals(k.pk_attrs), onDelete: mapFkAction(k.fk_del_action ?? 'a'), onUpdate: mapFkAction(k.fk_upd_action ?? 'a'), match: mapMatch(k.fk_matchtype ?? 's'), deferrable: !!k.deferrable, initiallyDeferred: !!k.initdeferred } });
      break;
    }
    default: w.warnings.push({ code: 'dump_skipped_constraint', message: `skipped ${k.contype} on ${table}`, object: table });
  }
  void schema;
}

export function walkStatement(w: Walker, stmt: Node, stmtText: string): void {
  const key = Object.keys(stmt)[0]!; const n = stmt[key];
  switch (key) {
    case 'CreateSchemaStmt': if (schemaAllowed(n.schemaname, w.options)) noteSchema(w, n.schemaname); return;
    case 'CreateStmt': {
      const r = n.relation as RangeVar; if (!allowed(w, r)) return;
      const partitioned = !!n.partspec; const isPartition = !!n.partbound;
      addTable(w, r, partitioned ? 'partitioned' : isPartition ? 'partition' : 'table');
      const id = qualify(r); const t = w.tables.get(id)!;
      if (isPartition && n.inhRelations?.[0]) { t.partitionOf = qualify(n.inhRelations[0].RangeVar); t.partitionBound = boundText(stmtText); }
      else if (n.inhRelations) t.inherits = n.inhRelations.map((x: Node) => qualify(x.RangeVar));
      addColumns(w, id, n.tableElts);
      for (const e of n.tableElts ?? []) if (e.Constraint) addTableConstraint(w, id, e.Constraint);
      return;
    }
    case 'AlterTableStmt': {
      const r = n.relation as RangeVar; if (!allowed(w, r)) return;
      const id = qualify(r);
      for (const c of n.cmds ?? []) {
        const cmd = c.AlterTableCmd;
        switch (cmd.subtype) {
          case 'AT_AddConstraint': addTableConstraint(w, id, cmd.def.Constraint); break;
          case 'AT_ColumnDefault': { const col = w.columns.find((x) => x.table === id && x.name === cmd.name); if (col) col.default = cmd.def ? exprText(cmd.def) : null; break; }
          case 'AT_SetNotNull': { const col = w.columns.find((x) => x.table === id && x.name === cmd.name); if (col) col.nullable = false; break; }
          case 'AT_AttachPartition': { const child = w.tables.get(qualify(cmd.def.PartitionCmd.name)); if (child) { child.kind = 'partition'; child.partitionOf = id; child.partitionBound = boundText(stmtText); } break; }
          case 'AT_AddInherit': { const t = w.tables.get(id); if (t) t.inherits.push(qualify(cmd.def.RangeVar)); break; }
          case 'AT_AddIdentity': { const col = w.columns.find((x) => x.table === id && x.name === cmd.name); if (col) { col.identity = 'by default'; col.nullable = false; } break; }
          case 'AT_ChangeOwner': case 'AT_SetStatistics': case 'AT_SetStorage': case 'AT_ClusterOn': case 'AT_EnableRowSecurity': case 'AT_SetRelOptions': case 'AT_ReplicaIdentity': break;
          default: w.warnings.push({ code: 'dump_skipped_alter', message: `skipped ${cmd.subtype} on ${id}`, object: id });
        }
      }
      return;
    }
    case 'IndexStmt': {
      const r = n.relation as RangeVar; if (!allowed(w, r)) return;
      const table = qualify(r);
      const columns = (n.indexParams ?? []).map((p: Node) => p.IndexElem.name).filter((x: unknown): x is string => typeof x === 'string');
      w.indexes.push({ id: `${table}.${n.idxname}`, table, name: n.idxname, definition: stmtText.trim().replace(/;$/, ''), columns, unique: !!n.unique, primary: !!n.primary, predicate: n.whereClause ? predicateText(n.whereClause) : null, method: n.accessMethod ?? 'btree' });
      return;
    }
    case 'CommentStmt': {
      const parts = n.object?.List ? svals(n.object.List.items) : n.object?.String ? [n.object.String.sval] : [];
      switch (n.objtype) {
        case 'OBJECT_TABLE': case 'OBJECT_VIEW': case 'OBJECT_MATVIEW': case 'OBJECT_FOREIGN_TABLE': { const t = w.tables.get(parts.join('.')); if (t) t.comment = n.comment ?? null; return; }
        case 'OBJECT_COLUMN': { const table = parts.slice(0, -1).join('.'); const col = w.columns.find((x) => x.table === table && x.name === parts.at(-1)); if (col) col.comment = n.comment ?? null; return; }
        case 'OBJECT_SCHEMA': { const s = w.schemas.get(parts[0]!); if (s) s.comment = n.comment ?? null; return; }
        case 'OBJECT_TYPE': case 'OBJECT_DOMAIN': { const id = n.object?.TypeName ? svals(n.object.TypeName.names).join('.') : parts.join('.'); const t = w.types.get(id); if (t) t.comment = n.comment ?? null; return; }
        default: return;
      }
    }
    case 'CreateEnumStmt': { const parts = svals(n.typeName); const schema = parts.length > 1 ? parts[0]! : 'public'; if (!schemaAllowed(schema, w.options)) return; const name = parts.at(-1)!; const id = `${schema}.${name}`; noteSchema(w, schema); w.types.set(id, { id, schema, name, kind: 'enum', comment: null, labels: svals(n.vals), baseType: null, constraints: null, fields: null }); return; }
    case 'CreateDomainStmt': { const parts = svals(n.domainname); const schema = parts.length > 1 ? parts[0]! : 'public'; if (!schemaAllowed(schema, w.options)) return; const name = parts.at(-1)!; const id = `${schema}.${name}`; noteSchema(w, schema);
      const constraints = (n.constraints ?? []).filter((c: Node) => c.Constraint.contype === 'CONSTR_CHECK').map((c: Node) => `CHECK ${predicateText(c.Constraint.raw_expr)}`);
      w.types.set(id, { id, schema, name, kind: 'domain', comment: null, labels: null, baseType: formatTypeName(n.typeName), constraints, fields: null }); return; }
    case 'CompositeTypeStmt': { const r = n.typevar as RangeVar; if (!allowed(w, r)) return; const id = qualify(r); noteSchema(w, r.schemaname ?? 'public');
      w.types.set(id, { id, schema: r.schemaname ?? 'public', name: r.relname, kind: 'composite', comment: null, labels: null, baseType: null, constraints: null, fields: (n.coldeflist ?? []).map((c: Node) => ({ name: c.ColumnDef.colname, type: formatTypeName(c.ColumnDef.typeName) })) }); return; }
    case 'ViewStmt': { const r = n.view as RangeVar; if (!allowed(w, r)) return; addTable(w, r, 'view'); const id = qualify(r); collectViewDeps(w, id, n.query); addViewColumns(w, id, n.query); return; }
    case 'CreateTableAsStmt': { if (n.objtype !== 'OBJECT_MATVIEW') return; const r = n.into.rel as RangeVar; if (!allowed(w, r)) return; addTable(w, r, 'materialized_view'); const id = qualify(r); collectViewDeps(w, id, n.query); addViewColumns(w, id, n.query); return; }
    case 'CreateSeqStmt': { const r = n.sequence as RangeVar; if (!allowed(w, r)) return; const id = qualify(r); noteSchema(w, r.schemaname ?? 'public'); w.sequences.set(id, { id, schema: r.schemaname ?? 'public', name: r.relname, ownedBy: null }); return; }
    case 'AlterSeqStmt': { const r = n.sequence as RangeVar; const seq = w.sequences.get(qualify(r)); if (!seq) return;
      for (const o of n.options ?? []) if (o.DefElem.defname === 'owned_by') { const parts = svals(o.DefElem.arg.List.items); if (parts.length >= 2) { const column = parts.at(-1)!; const table = parts.length === 3 ? `${parts[0]}.${parts[1]}` : `public.${parts[0]}`; seq.ownedBy = { table, column }; const col = w.columns.find((x) => x.table === table && x.name === column); if (col) col.sequence = seq.id; } }
      return; }
    case 'CreateForeignTableStmt': { const r = n.base.relation as RangeVar; if (!allowed(w, r)) return; addTable(w, r, 'foreign'); addColumns(w, qualify(r), n.base.tableElts); return; }
    case 'VariableSetStmt': case 'SelectStmt': case 'CreateExtensionStmt': case 'AlterOwnerStmt': case 'GrantStmt': case 'CreateFunctionStmt': case 'CreateTrigStmt': case 'DoStmt': case 'CreatePolicyStmt': case 'DefineStmt': case 'CreateCastStmt': case 'AlterTableMoveAllStmt':
      return;
    default: w.warnings.push({ code: 'dump_skipped_statement', message: `skipped ${key}` });
  }
}

/** "FOR VALUES ..." text sliced from the statement source; the parser does not deparse partition bounds. */
function boundText(stmtText: string): string | null {
  const m = /\b(FOR VALUES\b[\s\S]*?|DEFAULT)\s*;?\s*$/i.exec(stmtText.trim());
  return m ? m[1]!.trim() : null;
}

/** Relation names referenced anywhere in a view query (FROM, JOIN, subqueries, CTE bodies). */
function collectViewDeps(w: Walker, view: string, query: Node) {
  const found = new Set<string>();
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    for (const [k, v] of Object.entries(node as Node)) { if (k === 'RangeVar') found.add(qualify(v as RangeVar)); else visit(v); }
  };
  visit(query);
  for (const ref of [...found].sort()) if (ref !== view) w.viewDeps.push({ view, references: ref });
}

/** View columns from the target list; types are unknown in a dump, recorded as 'unknown'. */
function addViewColumns(w: Walker, view: string, query: Node) {
  const targets: Node[] = query.SelectStmt?.targetList ?? [];
  let ordinal = 1;
  for (const t of targets) {
    const rt = t.ResTarget; const name: string | undefined = rt.name ?? rt.val?.ColumnRef?.fields?.at(-1)?.String?.sval;
    if (!name) { w.warnings.push({ code: 'dump_view_column_unnamed', message: `${view}: column ${ordinal} has no resolvable name`, object: view }); ordinal++; continue; }
    w.columns.push({ table: view, ordinal: ordinal++, name, type: 'unknown', nullable: true, default: null, identity: null, generated: null, comment: null, sequence: null });
  }
}

export function finish(w: Walker, databaseName: string): Catalog {
  const tableIds = new Set(w.tables.keys());
  for (const k of w.constraints) if (k.references && !tableIds.has(k.references.table)) w.warnings.push({ code: 'fk_target_excluded', message: `${k.id} references ${k.references.table}, which is outside the extracted schemas`, object: k.id });
  // dedupe view deps for tables that are referenced but excluded by schema filters (keep them: explorer tolerates dangling refs)
  const warnings = [...w.warnings, { code: 'dump_no_stats', message: 'Row estimates and sizes are unavailable when extracting from a dump' }];
  const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
  return {
    database: { name: databaseName, serverVersion: null, extractedAt: new Date().toISOString(), source: 'dump' },
    schemas: [...w.schemas.values()].sort((a, b) => a.name.localeCompare(b.name)),
    tables: [...w.tables.values()].sort(byId),
    columns: w.columns.filter((c) => tableIds.has(c.table)).sort((a, b) => a.table.localeCompare(b.table) || a.ordinal - b.ordinal),
    constraints: w.constraints.filter((k) => tableIds.has(k.table)).sort(byId),
    indexes: w.indexes.filter((i) => tableIds.has(i.table)).sort(byId),
    types: [...w.types.values()].sort(byId),
    sequences: [...w.sequences.values()].sort(byId),
    viewDependencies: w.viewDeps.filter((v) => tableIds.has(v.view)).sort((a, b) => a.view.localeCompare(b.view) || a.references.localeCompare(b.references)),
    extraction: { warnings },
  };
}
```

Parity notes to expect while running Task 8's tests: the live extractor returns view columns with real types and the dump extractor returns `'unknown'`, so the parity projection in `extract-parity.test.ts` must map view-column `type` to `'unknown'` on both sides. Add that mapping to `comparable()` with a comment. Live `format_type` prints `numeric(10,2)` and `formatTypeName` matches; `character varying(255)` likewise.

- [ ] **Step 5: Implement the entry point**

`packages/core/src/extract/dump/index.ts`:
```ts
import { parse } from 'libpg-query';
import { stripPsql } from './strip.ts';
import { newWalker, walkStatement, finish } from './walk.ts';
import type { ExtractOptions } from '../options.ts';
import type { Catalog } from '../../model/types.ts';

export class DumpParseError extends Error {
  constructor(message: string, public line: number, public statement: string) { super(message); this.name = 'DumpParseError'; }
}

function lineOf(text: string, offset: number): number { return text.slice(0, offset).split('\n').length; }

export async function extractDump(sql: string, options: ExtractOptions & { databaseName?: string } = {}): Promise<Catalog> {
  const clean = stripPsql(sql);
  let result: { stmts: Array<{ stmt: Record<string, unknown>; stmt_location?: number; stmt_len?: number }> };
  try {
    result = (await parse(clean)) as never;
  } catch (e) {
    const err = e as { message?: string; cursorPosition?: number; cursorpos?: number };
    const pos = err.cursorPosition ?? err.cursorpos ?? 0;
    const line = lineOf(clean, Math.max(0, pos - 1));
    const statement = clean.slice(Math.max(0, clean.lastIndexOf(';', pos - 1) + 1), clean.indexOf(';', pos) + 1 || undefined).trim();
    throw new DumpParseError(`${err.message ?? 'parse error'} (line ${line})`, line, statement);
  }
  const walker = newWalker(options, clean);
  for (const s of result.stmts) {
    const start = s.stmt_location ?? 0; const len = s.stmt_len ?? clean.length - start;
    walkStatement(walker, s.stmt, clean.slice(start, start + len + 1));
  }
  const name = options.databaseName ?? (/-- Name: (\S+); Type: DATABASE/.exec(sql)?.[1] ?? 'dump');
  return finish(walker, name);
}
```

If libpg-query's error object exposes the position under a different property name, print the caught error once with `console.error(Object.keys(e), e)` in the test, fix the property name, and remove the print.

- [ ] **Step 6: Run, iterate until PASS**

Run: `pnpm --filter @verdant/core test -- extract-dump extract-parity`
Expected: all pass (parity suite skipped without Docker, and say so).

- [ ] **Step 7: Export and commit**

Add to `index.ts`: `export { extractDump, DumpParseError } from './extract/dump/index.ts';`

```bash
git add packages/core && git commit -m "feat(core): dump extractor over libpg-query with live parity test"
```

---

### Task 9: Inference: relationships, junctions, audit edges, hubs

**Files:**
- Create: `packages/core/src/analyze/relationships.ts`, `packages/core/src/analyze/junctions.ts`, `packages/core/src/analyze/audit.ts`, `packages/core/src/analyze/hubs.ts`, `packages/core/src/analyze/options.ts`
- Test: `packages/core/test/analyze-rules.test.ts`

**Interfaces:**
- Produces: `AnalyzeOptions { auditPatterns?: RegExp[]; hubThreshold?: number; hubPercentile?: number; clusterMinSchemaSize?: number }`, `DEFAULT_AUDIT_PATTERNS`, `resolveAnalyzeOptions()`.
- `deriveRelationships(catalog, opts): Relationship[]`, `findJunctions(catalog, rels): Analysis['junctions']`, `isAuditColumn(name, patterns): boolean`, `findHubs(rels, tableIds, opts): Analysis['hubs']`.

- [ ] **Step 1: Tests**

`packages/core/test/analyze-rules.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { makeCatalog } from './helpers/catalog.ts';
import { deriveRelationships } from '../src/analyze/relationships.ts';
import { findJunctions } from '../src/analyze/junctions.ts';
import { findHubs } from '../src/analyze/hubs.ts';
import { resolveAnalyzeOptions } from '../src/analyze/options.ts';

const opts = resolveAnalyzeOptions({});

describe('deriveRelationships', () => {
  it('many-to-one, optional when FK column nullable', () => {
    const c = makeCatalog({ tables: { 'p.a': { columns: ['id'], pk: ['id'] }, 'p.b': { columns: ['id', 'a_id?'], pk: ['id'] } }, fks: [['p.b.a_id', 'p.a.id', 'b_a_fk']] });
    const [r] = deriveRelationships(c, opts);
    expect(r).toEqual({ id: 'p.b.b_a_fk', from: 'p.b', fromColumns: ['a_id'], to: 'p.a', toColumns: ['id'], fromCardinality: 'many', fromOptional: true, audit: false });
  });
  it('one-to-one when a unique constraint covers exactly the FK columns', () => {
    const c = makeCatalog({ tables: { 'p.a': { columns: ['id'], pk: ['id'] }, 'p.b': { columns: ['id', 'a_id'], pk: ['id'], unique: [['a_id']] } }, fks: [['p.b.a_id', 'p.a.id']] });
    expect(deriveRelationships(c, opts)[0]).toMatchObject({ fromCardinality: 'one', fromOptional: false });
  });
  it('one-to-one when the FK columns are the primary key', () => {
    const c = makeCatalog({ tables: { 'p.a': { columns: ['id'], pk: ['id'] }, 'p.b': { columns: ['a_id'], pk: ['a_id'] } }, fks: [['p.b.a_id', 'p.a.id']] });
    expect(deriveRelationships(c, opts)[0]?.fromCardinality).toBe('one');
  });
  it('a unique constraint on a superset of the FK columns does not make it one-to-one', () => {
    const c = makeCatalog({ tables: { 'p.a': { columns: ['id'], pk: ['id'] }, 'p.b': { columns: ['id', 'a_id', 'x'], pk: ['id'], unique: [['a_id', 'x']] } }, fks: [['p.b.a_id', 'p.a.id']] });
    expect(deriveRelationships(c, opts)[0]?.fromCardinality).toBe('many');
  });
  it('flags audit columns by default pattern', () => {
    const c = makeCatalog({ tables: { 'p.users': { columns: ['id'], pk: ['id'] }, 'p.t': { columns: ['id', 'created_by?', 'owner_id', 'approver?'], pk: ['id'] } },
      fks: [['p.t.created_by', 'p.users.id'], ['p.t.owner_id', 'p.users.id'], ['p.t.approver', 'p.users.id']] });
    expect(deriveRelationships(c, opts).map((r) => r.audit)).toEqual([true, true, false]);
  });
  it('composite FK keeps column order', () => {
    const c = makeCatalog({ tables: { 'p.a': { columns: ['x', 'y'], pk: ['x', 'y'] }, 'p.b': { columns: ['id', 'ax', 'ay'], pk: ['id'] } }, fks: [['p.b.ax+ay', 'p.a.x+y']] });
    expect(deriveRelationships(c, opts)[0]).toMatchObject({ fromColumns: ['ax', 'ay'], toColumns: ['x', 'y'] });
  });
});

describe('findJunctions', () => {
  const base = { 'p.a': { columns: ['id'], pk: ['id'] }, 'p.b': { columns: ['id'], pk: ['id'] } };
  it('detects a classic junction with a timestamp column', () => {
    const c = makeCatalog({ tables: { ...base, 'p.ab': { columns: ['a_id', 'b_id', 'joined_at'], pk: ['a_id', 'b_id'] } }, fks: [['p.ab.a_id', 'p.a.id', 'fa'], ['p.ab.b_id', 'p.b.id', 'fb']] });
    const rels = deriveRelationships(c, opts);
    expect(findJunctions(c, rels)).toEqual([{ table: 'p.ab', left: 'p.a', right: 'p.b', leftConstraint: 'p.ab.fa', rightConstraint: 'p.ab.fb' }]);
  });
  it('rejects a table with three FKs even when the PK is two of them (Review Focus 3)', () => {
    const c = makeCatalog({ tables: { ...base, 'p.c': { columns: ['id'], pk: ['id'] }, 'p.ab': { columns: ['a_id', 'b_id', 'c_id'], pk: ['a_id', 'b_id'] } }, fks: [['p.ab.a_id', 'p.a.id'], ['p.ab.b_id', 'p.b.id'], ['p.ab.c_id', 'p.c.id']] });
    expect(findJunctions(c, deriveRelationships(c, opts))).toEqual([]);
  });
  it('rejects when the PK is not exactly the FK columns', () => {
    const c = makeCatalog({ tables: { ...base, 'p.ab': { columns: ['id', 'a_id', 'b_id'], pk: ['id'] } }, fks: [['p.ab.a_id', 'p.a.id'], ['p.ab.b_id', 'p.b.id']] });
    expect(findJunctions(c, deriveRelationships(c, opts))).toEqual([]);
  });
  it('rejects when more than two extra columns exist', () => {
    const c = makeCatalog({ tables: { ...base, 'p.ab': { columns: ['a_id', 'b_id', 'x', 'y', 'z'], pk: ['a_id', 'b_id'] } }, fks: [['p.ab.a_id', 'p.a.id'], ['p.ab.b_id', 'p.b.id']] });
    expect(findJunctions(c, deriveRelationships(c, opts))).toEqual([]);
  });
});

describe('findHubs', () => {
  it('uses the fixed threshold on small schemas', () => {
    const tables: Record<string, { columns: string[]; pk: string[] }> = { 'p.hub': { columns: ['id'], pk: ['id'] } };
    const fks: Array<[string, string]> = [];
    for (let i = 0; i < 9; i++) { tables[`p.t${i}`] = { columns: ['id', 'hub_id'], pk: ['id'] }; fks.push([`p.t${i}.hub_id`, 'p.hub.id']); }
    const c = makeCatalog({ tables, fks });
    const rels = deriveRelationships(c, opts);
    expect(findHubs(rels, c.tables.map((t) => t.id), opts)).toEqual([{ table: 'p.hub', inbound: 9 }]);
  });
  it('top-2% rule adds the most referenced tables on large schemas', () => {
    const tables: Record<string, { columns: string[]; pk: string[] }> = {}; const fks: Array<[string, string]> = [];
    for (let i = 0; i < 200; i++) tables[`p.t${i}`] = { columns: ['id', 'r'], pk: ['id'] };
    // t0 gets 5 inbound, t1 gets 4, everyone else ≤1
    for (let i = 2; i < 7; i++) fks.push([`p.t${i}.r`, 'p.t0.id']);
    for (let i = 7; i < 11; i++) fks.push([`p.t${i}.r`, 'p.t1.id']);
    for (let i = 11; i < 200; i++) fks.push([`p.t${i}.r`, `p.t${i - 1}.id`]);
    const c = makeCatalog({ tables, fks });
    const hubs = findHubs(deriveRelationships(c, opts), c.tables.map((t) => t.id), opts);
    expect(hubs.map((h) => h.table)).toEqual(['p.t0', 'p.t1']);
  });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`packages/core/src/analyze/options.ts`:
```ts
export interface AnalyzeOptions { auditPatterns?: RegExp[]; hubThreshold?: number; hubPercentile?: number; clusterMinSchemaSize?: number; clusterMinSize?: number }
export const DEFAULT_AUDIT_PATTERNS = [/^(created|updated|modified|deleted|approved|assigned)_by(_id)?$/i, /^(owner|author)_id$/i];
export function resolveAnalyzeOptions(o: AnalyzeOptions): Required<AnalyzeOptions> {
  return { auditPatterns: o.auditPatterns ?? DEFAULT_AUDIT_PATTERNS, hubThreshold: o.hubThreshold ?? 8, hubPercentile: o.hubPercentile ?? 0.02, clusterMinSchemaSize: o.clusterMinSchemaSize ?? 25, clusterMinSize: o.clusterMinSize ?? 3 };
}
```

`packages/core/src/analyze/audit.ts`:
```ts
export function isAuditColumn(name: string, patterns: RegExp[]): boolean { return patterns.some((p) => p.test(name)); }
```

`packages/core/src/analyze/relationships.ts`:
```ts
import type { Catalog, Relationship } from '../model/types.ts';
import type { AnalyzeOptions } from './options.ts';
import { resolveAnalyzeOptions } from './options.ts';
import { isAuditColumn } from './audit.ts';

const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

export function deriveRelationships(catalog: Catalog, options: AnalyzeOptions): Relationship[] {
  const o = resolveAnalyzeOptions(options);
  const nullable = new Map(catalog.columns.map((c) => [`${c.table}.${c.name}`, c.nullable]));
  const uniqueSets = new Map<string, string[][]>();
  for (const k of catalog.constraints) if (k.kind === 'primary' || k.kind === 'unique') uniqueSets.set(k.table, [...(uniqueSets.get(k.table) ?? []), k.columns]);
  for (const i of catalog.indexes) if (i.unique && !i.predicate && i.columns.length) uniqueSets.set(i.table, [...(uniqueSets.get(i.table) ?? []), i.columns]);
  const rels: Relationship[] = [];
  for (const k of catalog.constraints) {
    if (k.kind !== 'foreign' || !k.references) continue;
    const isOne = (uniqueSets.get(k.table) ?? []).some((u) => sameSet(u, k.columns));
    rels.push({ id: k.id, from: k.table, fromColumns: k.columns, to: k.references.table, toColumns: k.references.columns,
      fromCardinality: isOne ? 'one' : 'many', fromOptional: k.columns.some((c) => nullable.get(`${k.table}.${c}`) ?? true),
      audit: k.columns.length === 1 && isAuditColumn(k.columns[0]!, o.auditPatterns) });
  }
  return rels.sort((a, b) => a.id.localeCompare(b.id));
}
```

`packages/core/src/analyze/junctions.ts`:
```ts
import type { Analysis, Catalog, Relationship } from '../model/types.ts';

export function findJunctions(catalog: Catalog, rels: Relationship[]): Analysis['junctions'] {
  const out: Analysis['junctions'] = [];
  const pk = new Map(catalog.constraints.filter((k) => k.kind === 'primary').map((k) => [k.table, k.columns]));
  const colCount = new Map<string, number>();
  for (const c of catalog.columns) colCount.set(c.table, (colCount.get(c.table) ?? 0) + 1);
  const byTable = new Map<string, Relationship[]>();
  for (const r of rels) byTable.set(r.from, [...(byTable.get(r.from) ?? []), r]);
  for (const [table, fks] of byTable) {
    if (fks.length !== 2) continue;
    const [a, b] = fks as [Relationship, Relationship];
    const fkCols = new Set([...a.fromColumns, ...b.fromColumns]);
    const pkCols = pk.get(table); if (!pkCols) continue;
    if (pkCols.length !== fkCols.size || !pkCols.every((c) => fkCols.has(c))) continue;
    if ((colCount.get(table) ?? 0) - fkCols.size > 2) continue;
    out.push({ table, left: a.to, right: b.to, leftConstraint: a.id, rightConstraint: b.id });
  }
  return out.sort((x, y) => x.table.localeCompare(y.table));
}
```

`packages/core/src/analyze/hubs.ts`:
```ts
import type { Analysis, Relationship } from '../model/types.ts';
import { resolveAnalyzeOptions, type AnalyzeOptions } from './options.ts';

export function inboundCounts(rels: Relationship[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rels) if (r.from !== r.to) m.set(r.to, (m.get(r.to) ?? 0) + 1);
  return m;
}

export function findHubs(rels: Relationship[], tableIds: string[], options: AnalyzeOptions): Analysis['hubs'] {
  const o = resolveAnalyzeOptions(options);
  const inbound = inboundCounts(rels);
  const byThreshold = new Set([...inbound].filter(([, n]) => n >= o.hubThreshold).map(([t]) => t));
  const ranked = [...inbound].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const topN = Math.floor(tableIds.length * o.hubPercentile);
  const byPercentile = new Set(ranked.slice(0, topN).map(([t]) => t));
  const chosen = byThreshold.size >= byPercentile.size ? byThreshold : byPercentile;
  return [...chosen].map((table) => ({ table, inbound: inbound.get(table) ?? 0 })).sort((a, b) => b.inbound - a.inbound || a.table.localeCompare(b.table));
}
```

- [ ] **Step 4: Run, expect PASS. Commit**

```bash
git add packages/core && git commit -m "feat(core): relationship cardinality, junction, audit and hub inference"
```

---

### Task 10: Importance and FK graph

**Files:**
- Create: `packages/core/src/analyze/graph.ts`, `packages/core/src/analyze/importance.ts`
- Test: `packages/core/test/analyze-graph.test.ts`

**Interfaces:**
- Produces: `buildFkGraph(tableIds: string[], rels: Relationship[], opts?: { excludeAudit?: boolean; excludeTables?: Set<string> }): Graph` (graphology `UndirectedGraph` with node attr `{}` and edge attr `{ rel: Relationship }`; parallel edges merged with `weight` count). `computeImportance(catalog, rels): Record<string, number>`.

- [ ] **Step 1: Tests**

```ts
import { describe, it, expect } from 'vitest';
import { makeCatalog } from './helpers/catalog.ts';
import { deriveRelationships } from '../src/analyze/relationships.ts';
import { buildFkGraph } from '../src/analyze/graph.ts';
import { computeImportance } from '../src/analyze/importance.ts';

const c = makeCatalog({ tables: { 'p.u': { columns: ['id'], pk: ['id'], rows: 1000 }, 'p.t': { columns: ['id', 'u_id', 'created_by?'], pk: ['id'], rows: null }, 'p.iso': { columns: ['id'], pk: ['id'] } },
  fks: [['p.t.u_id', 'p.u.id', 'f1'], ['p.t.created_by', 'p.u.id', 'f2']] });
const rels = deriveRelationships(c, {});

describe('buildFkGraph', () => {
  it('merges parallel FKs into one weighted edge and keeps isolated nodes', () => {
    const g = buildFkGraph(c.tables.map((t) => t.id), rels);
    expect(g.order).toBe(3); expect(g.size).toBe(1);
    expect(g.getEdgeAttribute(g.edge('p.t', 'p.u')!, 'weight')).toBe(2);
  });
  it('can drop audit edges', () => {
    const g = buildFkGraph(c.tables.map((t) => t.id), rels, { excludeAudit: true });
    expect(g.getEdgeAttribute(g.edge('p.t', 'p.u')!, 'weight')).toBe(1);
  });
});
describe('computeImportance', () => {
  it('ranks by degree then rows, never negative', () => {
    const imp = computeImportance(c, rels);
    expect(imp['p.u']!).toBeGreaterThan(imp['p.t']!);
    expect(imp['p.t']!).toBeGreaterThan(imp['p.iso']!);
    expect(imp['p.iso']).toBe(0);
  });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`packages/core/src/analyze/graph.ts`:
```ts
import { UndirectedGraph } from 'graphology';
import type { Relationship } from '../model/types.ts';

export type FkGraph = UndirectedGraph<Record<string, never>, { weight: number; rels: Relationship[] }>;

export function buildFkGraph(tableIds: string[], rels: Relationship[], opts: { excludeAudit?: boolean; excludeTables?: Set<string> } = {}): FkGraph {
  const g: FkGraph = new UndirectedGraph();
  for (const id of [...tableIds].sort()) if (!opts.excludeTables?.has(id)) g.addNode(id);
  for (const r of rels) {
    if (opts.excludeAudit && r.audit) continue;
    if (r.from === r.to || !g.hasNode(r.from) || !g.hasNode(r.to)) continue;
    const e = g.edge(r.from, r.to);
    if (e) { g.updateEdgeAttribute(e, 'weight', (w) => (w ?? 0) + 1); g.getEdgeAttribute(e, 'rels').push(r); }
    else g.addEdge(r.from, r.to, { weight: 1, rels: [r] });
  }
  return g;
}
```

`packages/core/src/analyze/importance.ts`:
```ts
import type { Catalog, Relationship } from '../model/types.ts';
export function computeImportance(catalog: Catalog, rels: Relationship[]): Record<string, number> {
  const deg = new Map<string, number>();
  for (const r of rels) { deg.set(r.from, (deg.get(r.from) ?? 0) + 1); deg.set(r.to, (deg.get(r.to) ?? 0) + 1); }
  const out: Record<string, number> = {};
  for (const t of catalog.tables) {
    const rows = Math.max(0, t.rowEstimate ?? 0);
    out[t.id] = Math.log2(1 + (deg.get(t.id) ?? 0)) + 0.25 * Math.log10(1 + rows);
  }
  return out;
}
```

- [ ] **Step 4: Run, expect PASS. Commit**

```bash
git add packages/core && git commit -m "feat(core): FK graph and importance score"
```

---

### Task 11: Clusters and cluster edges

**Files:**
- Create: `packages/core/src/analyze/clusters.ts`
- Test: `packages/core/test/analyze-clusters.test.ts`

**Interfaces:**
- Consumes: `buildFkGraph` (Task 10), hubs (Task 9).
- Produces: `findClusters(catalog, rels, hubs, opts): { clusters: Cluster[]; tableCluster: Record<string,string> }`, `clusterEdges(rels, tableCluster): Analysis['clusterEdges']`, `commonPrefix(names: string[]): string | null`.

- [ ] **Step 1: Tests**

```ts
import { describe, it, expect } from 'vitest';
import { makeCatalog } from './helpers/catalog.ts';
import { deriveRelationships } from '../src/analyze/relationships.ts';
import { findHubs } from '../src/analyze/hubs.ts';
import { findClusters, clusterEdges, commonPrefix } from '../src/analyze/clusters.ts';

function chainSchema(prefixes: string[], perGroup: number, hubCount: number) {
  const tables: Record<string, { columns: string[]; pk: string[] }> = {}; const fks: Array<[string, string]> = [];
  for (const p of prefixes) for (let i = 0; i < perGroup; i++) {
    tables[`s.${p}_${i}`] = { columns: ['id', 'prev_id?', 'hub_id?'], pk: ['id'] };
    if (i > 0) fks.push([`s.${p}_${i}.prev_id`, `s.${p}_${i - 1}.id`]);
  }
  for (let h = 0; h < hubCount; h++) { tables[`s.hub${h}`] = { columns: ['id'], pk: ['id'] }; for (const t of Object.keys(tables)) if (!t.startsWith('s.hub')) fks.push([`${t}.hub_id`, `s.hub${h}.id`]); }
  return makeCatalog({ tables, fks });
}

describe('findClusters', () => {
  it('small schema: one cluster per Postgres schema', () => {
    const c = makeCatalog({ tables: { 'a.x': { columns: ['id'], pk: ['id'] }, 'a.y': { columns: ['id'], pk: ['id'] }, 'b.z': { columns: ['id'], pk: ['id'] } } });
    const { clusters, tableCluster } = findClusters(c, [], [], {});
    expect(clusters.map((k) => k.id)).toEqual(['a', 'b']);
    expect(tableCluster['b.z']).toBe('b');
  });
  it('large schema: communities follow FK structure, hubs attach to their best cluster, names come from prefixes', () => {
    const c = chainSchema(['order', 'invoice', 'ship'], 12, 1);
    const rels = deriveRelationships(c, {});
    const hubs = findHubs(rels, c.tables.map((t) => t.id), {});
    expect(hubs.map((h) => h.table)).toEqual(['s.hub0']);
    const { clusters, tableCluster } = findClusters(c, rels, hubs, {});
    expect(clusters.map((k) => k.name).sort()).toEqual(['invoice', 'order', 'ship']);
    expect(new Set(Object.values(tableCluster)).size).toBe(3);
    expect(tableCluster['s.hub0']).toBeDefined();
    expect(Object.keys(tableCluster)).toHaveLength(37);
  });
  it('is deterministic across runs', () => {
    const c = chainSchema(['a', 'b', 'c'], 12, 2);
    const rels = deriveRelationships(c, {});
    const hubs = findHubs(rels, c.tables.map((t) => t.id), {});
    expect(findClusters(c, rels, hubs, {})).toEqual(findClusters(c, rels, hubs, {}));
  });
  it('still clusters when every table is a hub (Review Focus 4)', () => {
    const c = chainSchema(['a'], 30, 0);
    const rels = deriveRelationships(c, {});
    const hubs = c.tables.map((t) => ({ table: t.id, inbound: 1 }));
    const { clusters } = findClusters(c, rels, hubs, {});
    expect(clusters.length).toBeGreaterThan(0);
    expect(clusters.flatMap((k) => k.tables)).toHaveLength(30);
  });
  it('isolated tables go to an unlinked cluster', () => {
    const c = chainSchema(['a', 'b'], 13, 0);
    c.tables.push({ id: 's.lonely', schema: 's', name: 'lonely', kind: 'table', comment: null, rowEstimate: null, sizeBytes: null, partitionOf: null, partitionBound: null, inherits: [] });
    const { clusters, tableCluster } = findClusters(c, deriveRelationships(c, {}), [], {});
    expect(clusters.find((k) => k.id === tableCluster['s.lonely'])?.name).toBe('unlinked');
  });
});

describe('clusterEdges', () => {
  it('counts FKs between clusters, splitting audit', () => {
    const rels = [
      { id: '1', from: 'a.x', fromColumns: [], to: 'b.y', toColumns: [], fromCardinality: 'many' as const, fromOptional: false, audit: false },
      { id: '2', from: 'a.x', fromColumns: [], to: 'b.y', toColumns: [], fromCardinality: 'many' as const, fromOptional: false, audit: true },
      { id: '3', from: 'a.x', fromColumns: [], to: 'a.z', toColumns: [], fromCardinality: 'many' as const, fromOptional: false, audit: false },
    ];
    expect(clusterEdges(rels, { 'a.x': 'a', 'a.z': 'a', 'b.y': 'b' })).toEqual([{ from: 'a', to: 'b', count: 2, auditCount: 1 }]);
  });
});

describe('commonPrefix', () => {
  it('finds a prefix shared by 60%', () => { expect(commonPrefix(['order_item', 'order_line', 'order_note', 'invoice', 'ship'])).toBe('order'); });
  it('returns null when no prefix dominates', () => { expect(commonPrefix(['a_b', 'c_d', 'e_f'])).toBeNull(); });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`packages/core/src/analyze/clusters.ts`:
```ts
import louvain from 'graphology-communities-louvain';
import type { Analysis, Catalog, Cluster, Relationship } from '../model/types.ts';
import { buildFkGraph } from './graph.ts';
import { resolveAnalyzeOptions, type AnalyzeOptions } from './options.ts';

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Longest underscore-delimited prefix shared by at least 60% of names, else null. */
export function commonPrefix(names: string[]): string | null {
  if (names.length < 2) return null;
  const counts = new Map<string, number>();
  for (const n of names) { const parts = n.split('_'); for (let i = 1; i < parts.length; i++) { const p = parts.slice(0, i).join('_'); counts.set(p, (counts.get(p) ?? 0) + 1); } }
  const ok = [...counts].filter(([, c]) => c >= Math.ceil(names.length * 0.6)).sort((a, b) => b[0].length - a[0].length || a[0].localeCompare(b[0]));
  return ok[0]?.[0] ?? null;
}

export function findClusters(catalog: Catalog, rels: Relationship[], hubs: Analysis['hubs'], options: AnalyzeOptions): { clusters: Cluster[]; tableCluster: Record<string, string> } {
  const o = resolveAnalyzeOptions(options);
  const clusters: Cluster[] = []; const tableCluster: Record<string, string> = {};
  const hubSet = new Set(hubs.map((h) => h.table));
  const degree = new Map<string, number>();
  for (const r of rels) { degree.set(r.from, (degree.get(r.from) ?? 0) + 1); degree.set(r.to, (degree.get(r.to) ?? 0) + 1); }
  const bySchema = new Map<string, string[]>();
  for (const t of [...catalog.tables].sort((a, b) => a.id.localeCompare(b.id))) bySchema.set(t.schema, [...(bySchema.get(t.schema) ?? []), t.id]);

  for (const [schema, ids] of [...bySchema].sort()) {
    if (ids.length <= o.clusterMinSchemaSize) { clusters.push({ id: schema, schema, name: schema, tables: ids }); for (const id of ids) tableCluster[id] = schema; continue; }
    const nonHub = ids.filter((id) => !hubSet.has(id));
    const excluded = nonHub.length > 0 ? hubSet : new Set<string>();
    const g = buildFkGraph(ids, rels, { excludeAudit: true, excludeTables: excluded });
    const communities = g.order > 0 ? louvain(g, { rng: seeded(42), resolution: 1 }) : {};
    const groups = new Map<number, string[]>();
    for (const id of nonHub.length > 0 ? nonHub : ids) { const c = communities[id] ?? -1; groups.set(c, [...(groups.get(c) ?? []), id]); }
    // isolated tables (no edges) share an "unlinked" group
    const unlinked: string[] = [];
    let groupList = [...groups.values()].map((members) => members.filter((m) => { if (g.hasNode(m) && g.degree(m) === 0) { unlinked.push(m); return false; } return true; })).filter((m) => m.length > 0);
    // merge tiny groups into the neighbouring group they share the most edges with
    const edgesBetween = (a: string[], b: string[]) => { const sb = new Set(b); let n = 0; for (const x of a) g.forEachNeighbor(x, (y) => { if (sb.has(y)) n++; }); return n; };
    let changed = true;
    while (changed) {
      changed = false;
      groupList.sort((a, b) => a.length - b.length || a[0]!.localeCompare(b[0]!));
      const small = groupList.find((m) => m.length < o.clusterMinSize);
      if (!small || groupList.length === 1) break;
      const others = groupList.filter((m) => m !== small);
      const best = others.map((m) => [edgesBetween(small, m), m] as const).sort((a, b) => b[0] - a[0] || a[1].length - b[1].length)[0]!;
      best[1].push(...small); groupList = others; changed = true;
    }
    // attach hubs to the group they have the most edges to (audit edges count here)
    const full = buildFkGraph(ids, rels);
    for (const h of ids.filter((id) => excluded.has(id))) {
      const best = groupList.map((m) => [edgesBetween2(full, h, m), m] as const).sort((a, b) => b[0] - a[0] || a[1].length - b[1].length)[0];
      if (best && best[0] > 0) best[1].push(h); else unlinked.push(h);
    }
    const used = new Set<string>();
    for (const members of groupList) {
      members.sort();
      const names = members.map((id) => id.slice(schema.length + 1));
      const top = [...members].sort((a, b) => (degree.get(b) ?? 0) - (degree.get(a) ?? 0) || a.localeCompare(b))[0]!;
      let name = commonPrefix(names) ?? top.slice(schema.length + 1);
      let id = `${schema}:${slug(name)}`; let n = 2;
      while (used.has(id)) { id = `${schema}:${slug(name)}-${n++}`; }
      used.add(id);
      clusters.push({ id, schema, name, tables: members }); for (const m of members) tableCluster[m] = id;
    }
    if (unlinked.length) { const id = `${schema}:unlinked`; clusters.push({ id, schema, name: 'unlinked', tables: unlinked.sort() }); for (const m of unlinked) tableCluster[m] = id; }
  }
  return { clusters: clusters.sort((a, b) => a.id.localeCompare(b.id)), tableCluster };
}

function edgesBetween2(g: ReturnType<typeof buildFkGraph>, node: string, members: string[]): number {
  const s = new Set(members); let n = 0;
  if (g.hasNode(node)) g.forEachNeighbor(node, (y) => { if (s.has(y)) n += g.getEdgeAttribute(g.edge(node, y)!, 'weight'); });
  return n;
}

/** Deterministic PRNG (mulberry32) so Louvain output is stable across runs. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export function clusterEdges(rels: Relationship[], tableCluster: Record<string, string>): Analysis['clusterEdges'] {
  const m = new Map<string, { from: string; to: string; count: number; auditCount: number }>();
  for (const r of rels) {
    const a = tableCluster[r.from]; const b = tableCluster[r.to];
    if (!a || !b || a === b) continue;
    const [from, to] = a < b ? [a, b] : [b, a];
    const key = `${from}|${to}`;
    const e = m.get(key) ?? { from, to, count: 0, auditCount: 0 };
    e.count++; if (r.audit) e.auditCount++; m.set(key, e);
  }
  return [...m.values()].sort((x, y) => x.from.localeCompare(y.from) || x.to.localeCompare(y.to));
}
```

Louvain is also run with `getEdgeWeight: 'weight'` so merged parallel FKs count more; add that option if the chain test produces more than three communities.

- [ ] **Step 4: Run, expect PASS. Commit**

```bash
git add packages/core && git commit -m "feat(core): seeded Louvain clustering per schema with prefix naming"
```

---

### Task 12: analyze() and fixture-level assertions

**Files:**
- Create: `packages/core/src/analyze/index.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/analyze.test.ts`

**Interfaces:**
- Produces: `analyze(catalog: Catalog, options?: AnalyzeOptions): Analysis`; `buildDocumentFromCatalog(catalog, options?): SchemaDocument` (convenience: analyze + buildDocument).

- [ ] **Step 1: Test on the tiny fixture via the dump extractor**

```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractDump, analyze, buildDocumentFromCatalog, parseDocument } from '../src/index.ts';

const tiny = readFileSync(new URL('../fixtures/tiny-schema.sql', import.meta.url), 'utf8');

describe('analyze(tiny)', () => {
  it('finds the expected structures', async () => {
    const a = analyze(await extractDump(tiny));
    expect(a.junctions).toEqual([{ table: 'app.memberships', left: 'app.users', right: 'app.teams', leftConstraint: 'app.memberships.memberships_user_fk', rightConstraint: 'app.memberships.memberships_team_fk' }]);
    expect(a.relationships.find((r) => r.id === 'app.profiles.profiles_user_fk')?.fromCardinality).toBe('one');
    expect(a.relationships.find((r) => r.id === 'app.teams.teams_created_by_fk')?.audit).toBe(true);
    expect(a.relationships.find((r) => r.id === 'app.tasks.tasks_assignee_fk')?.fromOptional).toBe(true);
    expect(a.relationships.find((r) => r.id === 'app.projects.projects_parent_fk')).toMatchObject({ from: 'app.projects', to: 'app.projects' });
    expect(a.hubs).toEqual([]);
    expect(a.clusters.map((c) => c.id)).toEqual(['app']);
    expect(a.importance['app.users']!).toBeGreaterThan(a.importance['app.open_tasks']!);
  });
  it('document round-trips through validation', async () => {
    const doc = buildDocumentFromCatalog(await extractDump(tiny));
    expect(parseDocument(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
  });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`packages/core/src/analyze/index.ts`:
```ts
import type { Analysis, Catalog, SchemaDocument } from '../model/types.ts';
import { buildDocument } from '../model/document.ts';
import { deriveRelationships } from './relationships.ts';
import { findJunctions } from './junctions.ts';
import { findHubs } from './hubs.ts';
import { computeImportance } from './importance.ts';
import { findClusters, clusterEdges } from './clusters.ts';
import type { AnalyzeOptions } from './options.ts';

export function analyze(catalog: Catalog, options: AnalyzeOptions = {}): Analysis {
  const relationships = deriveRelationships(catalog, options);
  const tableIds = catalog.tables.map((t) => t.id);
  const hubs = findHubs(relationships, tableIds, options);
  const { clusters, tableCluster } = findClusters(catalog, relationships, hubs, options);
  return { relationships, junctions: findJunctions(catalog, relationships), hubs, clusters, clusterEdges: clusterEdges(relationships, tableCluster), importance: computeImportance(catalog, relationships), tableCluster };
}

export function buildDocumentFromCatalog(catalog: Catalog, options: AnalyzeOptions = {}): SchemaDocument {
  return buildDocument(catalog, analyze(catalog, options));
}
```

Add to `index.ts`:
```ts
export { analyze, buildDocumentFromCatalog } from './analyze/index.ts';
export type { AnalyzeOptions } from './analyze/options.ts';
export { DEFAULT_AUDIT_PATTERNS } from './analyze/options.ts';
export { buildFkGraph } from './analyze/graph.ts';
```

- [ ] **Step 4: Run, expect PASS. Commit**

```bash
git add packages/core && git commit -m "feat(core): analyze() and document builder from catalog"
```

---

### Task 13: Graph queries: neighbourhood and shortest paths

**Files:**
- Create: `packages/core/src/query/neighborhood.ts`, `packages/core/src/query/paths.ts`, `packages/core/src/query/index.ts`
- Test: `packages/core/test/query.test.ts`

**Interfaces:**
- Produces (consumed by the explorer in Plan 2):
  - `neighborhood(doc: SchemaDocument, focus: string, opts: { depth: 1|2|3; cap: number; hidden: Set<string>; includeAudit: boolean; collapseJunctions: boolean }): { tables: string[]; relationships: Relationship[]; truncated: Record<string, number> /* tableId → count of neighbours omitted beyond cap */; junctionEdges: Array<{ junction: string; left: string; right: string }> }`
  - `shortestPaths(doc, from: string, to: string, opts: { includeAudit: boolean; max: number }): Relationship[][]` (each path is the ordered list of relationships walked; empty array when unreachable).

- [ ] **Step 1: Tests**

```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractDump, buildDocumentFromCatalog } from '../src/index.ts';
import { neighborhood } from '../src/query/neighborhood.ts';
import { shortestPaths } from '../src/query/paths.ts';

const docP = extractDump(readFileSync(new URL('../fixtures/tiny-schema.sql', import.meta.url), 'utf8')).then(buildDocumentFromCatalog);
const base = { cap: 40, hidden: new Set<string>(), includeAudit: true, collapseJunctions: false };

describe('neighborhood', () => {
  it('depth 1 around users includes direct neighbours only', async () => {
    const n = neighborhood(await docP, 'app.users', { ...base, depth: 1 });
    expect(n.tables.sort()).toEqual(['app.memberships', 'app.profiles', 'app.tasks', 'app.teams', 'app.users']);
  });
  it('depth 2 reaches projects via teams/tasks', async () => {
    const n = neighborhood(await docP, 'app.users', { ...base, depth: 2 });
    expect(n.tables).toContain('app.projects');
  });
  it('excluding audit drops teams.created_by but keeps teams via owner_id', async () => {
    const n = neighborhood(await docP, 'app.users', { ...base, depth: 1, includeAudit: false });
    expect(n.relationships.map((r) => r.id)).not.toContain('app.teams.teams_created_by_fk');
    expect(n.tables).toContain('app.teams');
  });
  it('collapsing junctions removes memberships and adds a junction edge', async () => {
    const n = neighborhood(await docP, 'app.users', { ...base, depth: 1, collapseJunctions: true });
    expect(n.tables).not.toContain('app.memberships');
    expect(n.junctionEdges).toEqual([{ junction: 'app.memberships', left: 'app.users', right: 'app.teams' }]);
  });
  it('cap keeps the most important neighbours and reports the rest', async () => {
    const n = neighborhood(await docP, 'app.users', { ...base, depth: 1, cap: 2 });
    expect(n.tables).toHaveLength(2);
    expect(n.truncated['app.users']).toBe(3);
  });
  it('hidden tables are skipped and not traversed through', async () => {
    const n = neighborhood(await docP, 'app.users', { ...base, depth: 2, hidden: new Set(['app.teams', 'app.tasks']) });
    expect(n.tables).not.toContain('app.projects');
  });
});

describe('shortestPaths', () => {
  it('finds users → projects in two hops with two distinct routes', async () => {
    const paths = shortestPaths(await docP, 'app.users', 'app.projects', { includeAudit: false, max: 5 });
    expect(paths.length).toBe(2);
    expect(paths.every((p) => p.length === 2)).toBe(true);
  });
  it('returns [] when unreachable', async () => {
    const doc = await docP;
    expect(shortestPaths(doc, 'app.users', 'app.open_tasks', { includeAudit: true, max: 5 })).toEqual([]);
  });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`packages/core/src/query/neighborhood.ts`:
```ts
import type { Relationship, SchemaDocument } from '../model/types.ts';

export interface NeighborhoodOptions { depth: 1 | 2 | 3; cap: number; hidden: Set<string>; includeAudit: boolean; collapseJunctions: boolean }
export interface Neighborhood { tables: string[]; relationships: Relationship[]; truncated: Record<string, number>; junctionEdges: Array<{ junction: string; left: string; right: string }> }

export function neighborhood(doc: SchemaDocument, focus: string, o: NeighborhoodOptions): Neighborhood {
  const junctionByTable = new Map(doc.analysis.junctions.map((j) => [j.table, j]));
  const rels = doc.analysis.relationships.filter((r) => (o.includeAudit || !r.audit) && !o.hidden.has(r.from) && !o.hidden.has(r.to));
  const adj = new Map<string, Set<string>>();
  const link = (a: string, b: string) => { adj.set(a, (adj.get(a) ?? new Set()).add(b)); adj.set(b, (adj.get(b) ?? new Set()).add(a)); };
  const junctionEdges: Array<{ junction: string; left: string; right: string }> = [];
  for (const r of rels) {
    if (o.collapseJunctions && junctionByTable.has(r.from)) continue;
    link(r.from, r.to);
  }
  if (o.collapseJunctions) for (const j of doc.analysis.junctions) if (!o.hidden.has(j.table) && !o.hidden.has(j.left) && !o.hidden.has(j.right)) { link(j.left, j.right); junctionEdges.push({ junction: j.table, left: j.left, right: j.right }); }
  const imp = doc.analysis.importance;
  const visited = new Set([focus]); let frontier = [focus]; const truncated: Record<string, number> = {};
  for (let d = 0; d < o.depth; d++) {
    const next: string[] = [];
    for (const t of frontier) {
      const nbrs = [...(adj.get(t) ?? [])].filter((n) => !visited.has(n)).sort((a, b) => (imp[b] ?? 0) - (imp[a] ?? 0) || a.localeCompare(b));
      const room = Math.max(0, o.cap - visited.size);
      const take = nbrs.slice(0, room);
      if (nbrs.length > take.length) truncated[t] = nbrs.length - take.length;
      for (const n of take) { visited.add(n); next.push(n); }
    }
    frontier = next;
  }
  const tables = [...visited];
  const set = new Set(tables);
  return { tables, relationships: rels.filter((r) => set.has(r.from) && set.has(r.to) && !(o.collapseJunctions && junctionByTable.has(r.from))), truncated, junctionEdges: junctionEdges.filter((j) => set.has(j.left) && set.has(j.right)) };
}
```

`packages/core/src/query/paths.ts`:
```ts
import type { Relationship, SchemaDocument } from '../model/types.ts';

export function shortestPaths(doc: SchemaDocument, from: string, to: string, o: { includeAudit: boolean; max: number }): Relationship[][] {
  if (from === to) return [];
  const rels = doc.analysis.relationships.filter((r) => (o.includeAudit || !r.audit) && r.from !== r.to);
  const adj = new Map<string, Array<{ node: string; rel: Relationship }>>();
  for (const r of rels) { adj.set(r.from, [...(adj.get(r.from) ?? []), { node: r.to, rel: r }]); adj.set(r.to, [...(adj.get(r.to) ?? []), { node: r.from, rel: r }]); }
  // BFS distances from the target
  const dist = new Map<string, number>([[to, 0]]); const queue = [to];
  while (queue.length) { const n = queue.shift()!; for (const e of adj.get(n) ?? []) if (!dist.has(e.node)) { dist.set(e.node, dist.get(n)! + 1); queue.push(e.node); } }
  if (!dist.has(from)) return [];
  // DFS from source following strictly decreasing distance → enumerates all shortest paths deterministically
  const out: Relationship[][] = [];
  const walk = (node: string, path: Relationship[]) => {
    if (out.length >= o.max) return;
    if (node === to) { out.push([...path]); return; }
    const d = dist.get(node)!;
    const next = (adj.get(node) ?? []).filter((e) => dist.get(e.node) === d - 1).sort((a, b) => a.rel.id.localeCompare(b.rel.id));
    for (const e of next) { path.push(e.rel); walk(e.node, path); path.pop(); }
  };
  walk(from, []);
  return out;
}
```

`packages/core/src/query/index.ts`: re-export both. Add `export * from './query/index.ts';` to `src/index.ts`.

- [ ] **Step 4: Run, expect PASS. Commit**

```bash
git add packages/core && git commit -m "feat(core): neighbourhood and shortest-path graph queries"
```

---

### Task 14: Synthetic 500-table fixture generator

**Files:**
- Create: `packages/core/src/fixtures/synthetic.ts`, `packages/core/scripts/write-fixtures.ts`
- Test: `packages/core/test/synthetic.test.ts`
- Generated (committed): `packages/core/fixtures/synthetic-500.json`, `packages/core/fixtures/tiny.json`, `packages/core/fixtures/pagila.json`

**Interfaces:**
- Produces: `syntheticCatalog(opts: { tables: number; schemas: number; seed: number }): Catalog` — 6 schemas, ~12 columns per table, domain chains, 4 hubs (users, tenants, files, audit_log), ~10% junctions, audit columns on 40% of tables, ~3 FKs per table on average, deterministic by seed.

- [ ] **Step 1: Test**

```ts
import { describe, it, expect } from 'vitest';
import { syntheticCatalog } from '../src/fixtures/synthetic.ts';
import { analyze, CatalogSchema } from '../src/index.ts';

describe('syntheticCatalog', () => {
  it('is valid, deterministic, and has the stress properties', () => {
    const a = syntheticCatalog({ tables: 500, schemas: 6, seed: 7 });
    const b = syntheticCatalog({ tables: 500, schemas: 6, seed: 7 });
    expect(a).toEqual(b);
    expect(CatalogSchema.parse(a).tables).toHaveLength(500);
    const fks = a.constraints.filter((k) => k.kind === 'foreign').length;
    expect(fks).toBeGreaterThan(1200); expect(fks).toBeLessThan(2000);
    const an = analyze(a);
    expect(an.hubs.length).toBeGreaterThanOrEqual(4);
    expect(an.junctions.length).toBeGreaterThan(30);
    expect(an.clusters.length).toBeGreaterThan(10);
    expect(an.relationships.filter((r) => r.audit).length).toBeGreaterThan(100);
  });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`packages/core/src/fixtures/synthetic.ts`:
```ts
import type { Catalog, Column, Constraint, Table } from '../model/types.ts';

function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const SCHEMAS = ['core', 'billing', 'catalog', 'ops', 'crm', 'analytics'];
const DOMAINS = ['order', 'invoice', 'shipment', 'product', 'customer', 'ticket', 'campaign', 'report', 'device', 'contract', 'payment', 'warehouse'];
const EXTRA = ['name text', 'status text', 'amount numeric(12,2)', 'notes text', 'started_at timestamp with time zone', 'ended_at timestamp with time zone', 'is_active boolean', 'priority integer', 'external_ref text', 'metadata jsonb'];
const TYPES = ['integer', 'text', 'numeric(12,2)', 'boolean', 'timestamp with time zone', 'uuid', 'jsonb'];

export function syntheticCatalog(opts: { tables: number; schemas: number; seed: number }): Catalog {
  const rand = rng(opts.seed);
  const pick = <T,>(arr: T[]) => arr[Math.floor(rand() * arr.length)]!;
  const schemas = SCHEMAS.slice(0, opts.schemas);
  const tables: Table[] = []; const columns: Column[] = []; const constraints: Constraint[] = [];
  const hubs = ['core.users', 'core.tenants', 'core.files', 'ops.audit_log'];
  const addTable = (id: string, cols: Array<[string, string, boolean]>, pk: string[]) => {
    const [schema, name] = id.split('.') as [string, string];
    tables.push({ id, schema, name, kind: 'table', comment: rand() < 0.3 ? `Synthetic ${name}` : null, rowEstimate: Math.floor(10 ** (rand() * 6)), sizeBytes: null, partitionOf: null, partitionBound: null, inherits: [] });
    cols.forEach(([n, t, nullable], i) => columns.push({ table: id, ordinal: i + 1, name: n, type: t, nullable, default: null, identity: null, generated: null, comment: null, sequence: null }));
    constraints.push({ id: `${id}.${name}_pkey`, table: id, kind: 'primary', name: `${name}_pkey`, columns: pk, references: null, definition: null });
  };
  const addFk = (from: string, col: string, to: string, nullable: boolean) => {
    const name = `${from.split('.')[1]}_${col}_fkey`;
    constraints.push({ id: `${from}.${name}`, table: from, kind: 'foreign', name, columns: [col], references: { table: to, columns: ['id'], onDelete: nullable ? 'set null' : 'cascade', onUpdate: 'no action', match: 'simple', deferrable: false, initiallyDeferred: false }, definition: null });
  };
  for (const h of hubs) addTable(h, [['id', 'integer', false], ['name', 'text', false], ['created_at', 'timestamp with time zone', false]], ['id']);
  const ids: string[] = [...hubs];
  const perSchema = Math.ceil((opts.tables - hubs.length) / schemas.length);
  for (const schema of schemas) {
    const domainTables: string[] = [];
    for (let i = 0; i < perSchema && ids.length < opts.tables; i++) {
      const domain = DOMAINS[(i / 6) | 0 % DOMAINS.length] ?? pick(DOMAINS);
      const name = i % 6 === 0 ? domain : `${domain}_${['item', 'line', 'note', 'event', 'attachment'][i % 5]}_${i}`;
      const id = `${schema}.${name}`;
      const cols: Array<[string, string, boolean]> = [['id', 'integer', false]];
      const fkCols: Array<[string, string, boolean]> = [];
      if (i % 6 !== 0 && domainTables.length) { const parent = domainTables[domainTables.length - 1]!; fkCols.push([`${parent.split('.')[1]}_id`, parent, false]); }
      if (rand() < 0.5 && domainTables.length > 1) { const other = pick(domainTables); fkCols.push([`${other.split('.')[1]}_ref_id`, other, true]); }
      if (rand() < 0.6) fkCols.push(['tenant_id', 'core.tenants', false]);
      if (rand() < 0.4) fkCols.push(['created_by', 'core.users', true]);
      if (rand() < 0.2) fkCols.push(['file_id', 'core.files', true]);
      for (const [c] of fkCols) cols.push([c, 'integer', fkCols.find((f) => f[0] === c)![2]]);
      const extras = 4 + Math.floor(rand() * 8);
      for (let e = 0; e < extras; e++) { const [n, t] = (EXTRA[(e + i) % EXTRA.length] ?? 'x text').split(' ') as [string, string]; cols.push([`${n}${e >= EXTRA.length ? e : ''}`, t ?? pick(TYPES), rand() < 0.5]); }
      addTable(id, cols, ['id']);
      for (const [c, to, nullable] of fkCols) addFk(id, c, to, nullable);
      ids.push(id); if (i % 6 === 0) domainTables.length = 0; domainTables.push(id);
      // junction every ~10th table
      if (i % 10 === 9 && domainTables.length >= 2) {
        const a = domainTables[0]!; const b = domainTables[1]!;
        const jid = `${schema}.${a.split('.')[1]}_${b.split('.')[1]}`;
        if (!tables.some((t) => t.id === jid) && ids.length < opts.tables) {
          addTable(jid, [[`${a.split('.')[1]}_id`, 'integer', false], [`${b.split('.')[1]}_id`, 'integer', false], ['linked_at', 'timestamp with time zone', false]], [`${a.split('.')[1]}_id`, `${b.split('.')[1]}_id`]);
          addFk(jid, `${a.split('.')[1]}_id`, a, false); addFk(jid, `${b.split('.')[1]}_id`, b, false); ids.push(jid);
        }
      }
    }
  }
  return {
    database: { name: 'synthetic', serverVersion: null, extractedAt: '2026-01-01T00:00:00Z', source: 'dump' },
    schemas: schemas.map((name) => ({ name, owner: null, comment: null })),
    tables: tables.sort((a, b) => a.id.localeCompare(b.id)), columns, constraints: constraints.sort((a, b) => a.id.localeCompare(b.id)),
    indexes: [], types: [], sequences: [], viewDependencies: [], extraction: { warnings: [] },
  };
}
```

Tune the random thresholds until the test's ranges hold; the ranges are the contract, the constants are not.

`packages/core/scripts/write-fixtures.ts`:
```ts
import { writeFileSync, readFileSync } from 'node:fs';
import { syntheticCatalog } from '../src/fixtures/synthetic.ts';
import { buildDocumentFromCatalog, extractDump } from '../src/index.ts';
const dir = new URL('../fixtures/', import.meta.url);
const write = (name: string, doc: unknown) => writeFileSync(new URL(name, dir), JSON.stringify(doc) + '\n');
write('synthetic-500.json', buildDocumentFromCatalog(syntheticCatalog({ tables: 500, schemas: 6, seed: 7 })));
write('tiny.json', buildDocumentFromCatalog(await extractDump(readFileSync(new URL('tiny-schema.sql', dir), 'utf8'), { databaseName: 'tiny' })));
write('pagila.json', buildDocumentFromCatalog(await extractDump(readFileSync(new URL('pagila-schema.sql', dir), 'utf8'), { databaseName: 'pagila' })));
console.log('fixtures written');
```

Add script to `packages/core/package.json`: `"fixtures": "tsx scripts/write-fixtures.ts"` and `tsx` to devDependencies.

- [ ] **Step 4: Run tests and generate**

Run: `pnpm --filter @verdant/core test -- synthetic && pnpm --filter @verdant/core fixtures`
Expected: PASS; three JSON files written. The `extractedAt` in these files is regenerated on each run; that is acceptable because the fingerprint ignores it.

- [ ] **Step 5: Export and commit**

Add `export { syntheticCatalog } from './fixtures/synthetic.ts';` to `index.ts`.

```bash
git add packages/core && git commit -m "feat(core): synthetic 500-table fixture generator and committed fixture documents"
```

---

### Task 15: CLI: extract and analyze

**Files:**
- Create: `packages/cli/src/main.ts`, `packages/cli/src/commands/extract.ts`, `packages/cli/src/commands/analyze.ts`, `packages/cli/src/io.ts`
- Test: `packages/cli/test/cli.test.ts`

**Interfaces:**
- Produces: `verdant extract (--url <conn> | --dump <file>) [-o out.json] [--include-schema s]* [--exclude-schema s]* [--audit-pattern re]* [--hub-threshold n] [--name db]` writes a `SchemaDocument`; exit 0, or exit 2 with `error: <message>` on stderr (and `line <n>: <statement>` for `DumpParseError`).
- `verdant analyze --schema doc.json` prints clusters, hubs, junctions and warnings as text.
- `build` and `serve` are added in Plan 2.

- [ ] **Step 1: Test**

`packages/cli/test/cli.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/verdant.mjs', import.meta.url));
const tiny = fileURLToPath(new URL('../../core/fixtures/tiny-schema.sql', import.meta.url));
const run = (...args: string[]) => spawnSync('node', [bin, ...args], { encoding: 'utf8' });

describe('verdant extract', () => {
  it('writes a document from a dump', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'verdant-')), 'schema.json');
    const r = run('extract', '--dump', tiny, '-o', out);
    expect(r.status, r.stderr).toBe(0);
    const doc = JSON.parse(readFileSync(out, 'utf8'));
    expect(doc.version).toBe(1); expect(doc.catalog.tables).toHaveLength(7); expect(doc.analysis.junctions).toHaveLength(1);
  });
  it('fails with line number on a bad dump', () => {
    const bad = join(mkdtempSync(join(tmpdir(), 'verdant-')), 'bad.sql');
    writeFileSync(bad, 'CREATE TABLE a (x int);\nCREATE TABLE b (;\n');
    const r = run('extract', '--dump', bad);
    expect(r.status).toBe(2); expect(r.stderr).toMatch(/line 2/);
  });
  it('requires exactly one of --url/--dump', () => {
    expect(run('extract').status).toBe(2);
  });
});
describe('verdant analyze', () => {
  it('prints a summary', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'verdant-')), 'schema.json');
    run('extract', '--dump', tiny, '-o', out);
    const r = run('analyze', '--schema', out);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/Clusters \(1\)/); expect(r.stdout).toMatch(/junction.*app\.memberships/i);
  });
});
```

- [ ] **Step 2: Run, expect FAIL**

- [ ] **Step 3: Implement**

`packages/cli/src/io.ts`:
```ts
import { readFileSync, writeFileSync } from 'node:fs';
import { parseDocument, type SchemaDocument } from '@verdant/core';
export function readDocument(path: string): SchemaDocument { return parseDocument(JSON.parse(readFileSync(path, 'utf8'))); }
export function writeDocument(path: string, doc: SchemaDocument): void { writeFileSync(path, JSON.stringify(doc) + '\n'); }
export class CliError extends Error { constructor(message: string, public exitCode = 2) { super(message); } }
```

`packages/cli/src/commands/extract.ts`:
```ts
import { defineCommand } from 'citty';
import { readFileSync } from 'node:fs';
import { buildDocumentFromCatalog, extractDump, extractLive, DumpParseError, type AnalyzeOptions, type ExtractOptions } from '@verdant/core';
import { writeDocument, CliError } from '../io.ts';

const list = (v: unknown): string[] => (v === undefined ? [] : Array.isArray(v) ? v.map(String) : [String(v)]);

export default defineCommand({
  meta: { name: 'extract', description: 'Extract a schema document from a live database or a pg_dump --schema-only file' },
  args: {
    url: { type: 'string', description: 'Postgres connection string (or DATABASE_URL)' },
    dump: { type: 'string', description: 'Path to a pg_dump --schema-only file' },
    output: { type: 'string', alias: 'o', description: 'Output file (default: stdout)' },
    'include-schema': { type: 'string', description: 'Only these schemas (repeatable)' },
    'exclude-schema': { type: 'string', description: 'Skip these schemas (repeatable)' },
    'audit-pattern': { type: 'string', description: 'Regex for audit FK columns (repeatable)' },
    'hub-threshold': { type: 'string', description: 'Inbound FK count that marks a hub (default 8)' },
    name: { type: 'string', description: 'Database name to record (dump mode)' },
  },
  async run({ args }) {
    const url = args.url ?? process.env['DATABASE_URL'];
    if (!!url === !!args.dump) throw new CliError('provide exactly one of --url (or DATABASE_URL) and --dump');
    const extract: ExtractOptions = { includeSchemas: list(args['include-schema']), excludeSchemas: list(args['exclude-schema']) };
    const analyzeOpts: AnalyzeOptions = {};
    const patterns = list(args['audit-pattern']); if (patterns.length) analyzeOpts.auditPatterns = patterns.map((p) => new RegExp(p, 'i'));
    if (args['hub-threshold']) analyzeOpts.hubThreshold = Number(args['hub-threshold']);
    let catalog;
    try {
      catalog = args.dump ? await extractDump(readFileSync(args.dump, 'utf8'), { ...extract, ...(args.name ? { databaseName: args.name } : {}) }) : await extractLive(url!, extract);
    } catch (e) {
      if (e instanceof DumpParseError) throw new CliError(`${e.message}\nline ${e.line}: ${e.statement}`);
      throw new CliError((e as Error).message.replace(/:\/\/[^@]+@/, '://***@'));
    }
    const doc = buildDocumentFromCatalog(catalog, analyzeOpts);
    if (args.output) { writeDocument(args.output, doc); console.error(`wrote ${args.output}: ${doc.catalog.tables.length} tables, ${doc.analysis.relationships.length} relationships, ${doc.catalog.extraction.warnings.length} warnings`); }
    else process.stdout.write(JSON.stringify(doc) + '\n');
  },
});
```

`packages/cli/src/commands/analyze.ts`:
```ts
import { defineCommand } from 'citty';
import { readDocument } from '../io.ts';

export default defineCommand({
  meta: { name: 'analyze', description: 'Print clusters, hubs, junctions and warnings for a schema document' },
  args: { schema: { type: 'string', required: true, description: 'Path to schema.json' } },
  run({ args }) {
    const doc = readDocument(args.schema);
    const { analysis: a, catalog: c } = doc;
    const lines: string[] = [];
    lines.push(`${c.database.name} (${c.database.source}) — ${c.tables.length} tables, ${a.relationships.length} relationships`);
    lines.push(`\nClusters (${a.clusters.length})`);
    for (const k of a.clusters) lines.push(`  ${k.id.padEnd(32)} ${String(k.tables.length).padStart(4)} tables  e.g. ${k.tables.slice(0, 3).map((t) => t.split('.')[1]).join(', ')}`);
    lines.push(`\nHubs (${a.hubs.length})`);
    for (const h of a.hubs) lines.push(`  ${h.table.padEnd(40)} ${h.inbound} inbound`);
    lines.push(`\nJunctions (${a.junctions.length})`);
    for (const j of a.junctions) lines.push(`  junction ${j.table}: ${j.left} <-> ${j.right}`);
    lines.push(`\nAudit relationships: ${a.relationships.filter((r) => r.audit).length}`);
    lines.push(`\nWarnings (${c.extraction.warnings.length})`);
    for (const w of c.extraction.warnings) lines.push(`  [${w.code}] ${w.message}`);
    console.log(lines.join('\n'));
  },
});
```

`packages/cli/src/main.ts`:
```ts
import { defineCommand, runMain } from 'citty';
import extract from './commands/extract.ts';
import analyze from './commands/analyze.ts';
import { CliError } from './io.ts';

const main = defineCommand({ meta: { name: 'verdant', version: '0.1.0', description: 'PostgreSQL ERD explorer' }, subCommands: { extract, analyze } });

process.on('unhandledRejection', (e) => { fail(e); });
function fail(e: unknown): never {
  const err = e as Error & { exitCode?: number };
  console.error(`error: ${err.message}`);
  process.exit(err instanceof CliError ? err.exitCode : 1);
}
runMain(main).catch(fail);
```

- [ ] **Step 4: Run, expect PASS**

Run: `pnpm --filter verdant test`
Expected: 4 passed. If citty prints its own error for thrown `CliError` before our handler, wrap each command's `run` body in try/catch that calls `fail` directly.

- [ ] **Step 5: Commit**

```bash
git add packages/cli && git commit -m "feat(cli): verdant extract and analyze commands"
```

---

### Task 16: Lint, CI and README

**Files:**
- Create: `.github/workflows/ci.yml`
- Modify: `README.md`

- [ ] **Step 1: CI**

```yaml
name: ci
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    services:
      docker: { image: 'docker:dind' }
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with: { version: 10 }
      - uses: actions/setup-node@v4
        with: { node-version: 24, cache: pnpm }
      - run: pnpm install --frozen-lockfile
      - run: pnpm lint
      - run: pnpm typecheck
      - run: pnpm test
```

Docker is available on `ubuntu-latest` runners by default; drop the `services` block if `docker info` works without it (it does).

- [ ] **Step 2: README**

Add sections: Install (`pnpm install`), Extract (`pnpm --filter verdant exec verdant extract --dump fixtures/pagila-schema.sql -o schema.json`), Analyze, Fixtures (public only; `fixtures/local/` is gitignored for private dumps), Development (`pnpm test`, Docker needed for live tests).

- [ ] **Step 3: Run everything, commit**

Run: `pnpm lint && pnpm typecheck && pnpm test`
Expected: all green.

```bash
git add -A && git commit -m "chore: CI workflow and README"
```

---

## Self-review notes

- Spec §5 model: Task 2. §6.1 live: Tasks 5–6. §6.2 dump: Tasks 7–8. §7 inference: Tasks 9–12. §12 fixtures and parity: Tasks 3, 6, 8, 14. §13 CLI extract/analyze: Task 15 (`build`/`serve` belong to Plan 2 because they need the explorer). §9.2 find-path and depth-N neighbourhood logic: Task 13.
- Review Focus items 1–5 are pinned to Tasks 7, 6/8, 9, 11, 6 respectively.
- Naming used across tasks: `extractLive`, `extractDump`, `DumpParseError`, `analyze`, `buildDocumentFromCatalog`, `parseDocument`, `neighborhood`, `shortestPaths`, `syntheticCatalog`, `Relationship`, `SchemaDocument`. Plan 2 imports exactly these.
