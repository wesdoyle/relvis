import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extractDump } from '../src/extract/dump/index.ts';
import { extractLive } from '../src/extract/live/index.ts';
import { dockerAvailable, withPostgres } from './helpers/docker-pg.ts';
import type { Catalog } from '../src/index.ts';

const pagilaPath = fileURLToPath(new URL('../fixtures/pagila-schema.sql', import.meta.url));

// Row order follows the database collation on the live side and code-point order on the dump side, so both are sorted here.
const byKey = <T>(key: (x: T) => string) => (a: T, b: T) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);

// Live format_type()/pg_get_expr() omit the schema of types visible on the search_path (public); a dump always qualifies them.
const unpublic = (s: string | null) => s?.replace(/\bpublic\./g, '') ?? null;

/** The comparable projection: everything except fields documented as null or textually different in dump mode. */
function comparable(c: Catalog) {
  const viewIds = new Set(c.tables.filter((t) => t.kind === 'view' || t.kind === 'materialized_view').map((t) => t.id));
  const byId = byKey<{ id: string }>((x) => x.id);
  return {
    schemas: c.schemas.map((s) => s.name).sort(),
    // partitionBound is the dump's literal text; live prints timestamptz bounds normalized to the session time zone.
    tables: c.tables.map(({ rowEstimate: _r, sizeBytes: _s, partitionBound: _b, ...t }) => t).sort(byId),
    // The dump cannot infer view column types, so they are projected to 'unknown' on both sides.
    columns: c.columns
      .map(({ default: _d, generated: _g, ...x }) => ({ ...x, type: viewIds.has(x.table) ? 'unknown' : unpublic(x.type) }))
      .sort(byKey((x) => `${x.table}\u0000${String(x.ordinal).padStart(6, '0')}`)),
    constraints: c.constraints.map(({ definition: _d, ...k }) => k).sort(byId),
    indexes: c.indexes.map(({ definition: _d, ...i }) => ({ ...i, predicate: unpublic(i.predicate) })).sort(byId),
    types: c.types.map(({ constraints: _k, ...t }) => ({ ...t, baseType: unpublic(t.baseType), fields: t.fields?.map((f) => ({ ...f, type: unpublic(f.type)! })) ?? null })).sort(byId),
    sequences: [...c.sequences].sort(byId),
    viewDependencies: [...c.viewDependencies].sort(byKey((v) => `${v.view}\u0000${v.references}`)),
  };
}

const tinyPaths = ['../fixtures/tiny-schema.sql', '../fixtures/tiny-extra-schema.sql'].map((p) => fileURLToPath(new URL(p, import.meta.url)));

// defaults agree once CAST(x AS t) is normalized to x::t
const norm = (s: string | null) => unpublic(s)?.replace(/CAST\((.+?) AS (.+?)\)/g, '$1::$2');

async function parity(files: string[]) {
  const fromDump = await extractDump(files.map((f) => readFileSync(f, 'utf8')).join('\n'));
  await withPostgres(files, async (url) => {
    const fromLive = await extractLive(url);
    expect(comparable(fromDump)).toEqual(comparable(fromLive));
    for (const col of fromLive.columns) {
      const d = fromDump.columns.find((x) => x.table === col.table && x.name === col.name)!;
      expect(norm(d.default), `${col.table}.${col.name}`).toBe(norm(col.default));
    }
  });
}

describe.skipIf(!dockerAvailable())('live/dump parity', () => {
  it('Pagila: produces the same catalog projection', async () => { await parity([pagilaPath]); }, 120_000);
  it('tiny + tiny-extra: produces the same catalog projection', async () => { await parity(tinyPaths); }, 120_000);
});
