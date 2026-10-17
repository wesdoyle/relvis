import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extractDump } from '../src/extract/dump/index.ts';
import { extractLive } from '../src/extract/live/index.ts';
import { dockerAvailable, usePostgres, type PgServer } from './helpers/docker-pg.ts';
import { fingerprint, type Catalog } from '../src/index.ts';

const pagilaPath = fileURLToPath(new URL('../fixtures/pagila-schema.sql', import.meta.url));

// Both extractors emit code-unit order (util/compare.ts); the projection sorts again so a mismatch reports as a content diff, not an order diff.
const byKey = <T>(key: (x: T) => string) => (a: T, b: T) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);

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
      .map(({ default: _d, generated: _g, ...x }) => ({ ...x, type: viewIds.has(x.table) ? 'unknown' : x.type }))
      .sort(byKey((x) => `${x.table}\u0000${String(x.ordinal).padStart(6, '0')}`)),
    constraints: c.constraints.map(({ definition: _d, ...k }) => k).sort(byId),
    indexes: c.indexes.map(({ definition: _d, ...i }) => i).sort(byId),
    types: c.types.map(({ constraints: _k, ...t }) => t).sort(byId),
    sequences: [...c.sequences].sort(byId),
    viewDependencies: [...c.viewDependencies].sort(byKey((v) => `${v.view}\u0000${v.references}`)),
  };
}

const tinyPaths = ['../fixtures/tiny-schema.sql', '../fixtures/tiny-extra-schema.sql'].map((p) => fileURLToPath(new URL(p, import.meta.url)));

// defaults agree once CAST(x AS t) is normalized to x::t
const norm = (s: string | null) => s?.replace(/CAST\((.+?) AS (.+?)\)/g, '$1::$2');

async function parity(pg: PgServer, files: string[]) {
  const fromDump = await extractDump(files.map((f) => readFileSync(f, 'utf8')).join('\n'));
  const fromLive = await extractLive(pg.database(files));
  expect(comparable(fromDump)).toEqual(comparable(fromLive));
  for (const col of fromLive.columns) {
    const d = fromDump.columns.find((x) => x.table === col.table && x.name === col.name)!;
    expect(norm(d.default), `${col.table}.${col.name}`).toBe(norm(col.default));
  }
}

describe.skipIf(!dockerAvailable())('live/dump parity', () => {
  const pg = usePostgres();
  it('Pagila: produces the same catalog projection', async () => { await parity(pg, [pagilaPath]); }, 120_000);
  it('tiny + tiny-extra: produces the same catalog projection', async () => { await parity(pg, tinyPaths); }, 120_000);
  it('tiny: live and dump extractions share a fingerprint', async () => {
    // The fingerprint covers the database name; the dump is given the name of the database the live side reads.
    const fromDump = await extractDump(readFileSync(tinyPaths[0]!, 'utf8'), { databaseName: 'tiny_fp' });
    expect(fingerprint(await extractLive(pg.database([tinyPaths[0]!], 'tiny_fp')))).toBe(fingerprint(fromDump));
  }, 120_000);
});
