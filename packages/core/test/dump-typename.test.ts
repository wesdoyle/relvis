import { describe, it, expect } from 'vitest';
import { parse } from 'libpg-query';
import { formatTypeName, type TypeName } from '../src/extract/dump/typename.ts';

async function typeOf(sqlType: string): Promise<string> {
  const r = await parse(`CREATE TABLE t (c ${sqlType});`);
  const stmt = r.stmts?.[0]?.stmt as { CreateStmt: { tableElts: { ColumnDef: { typeName: TypeName } }[] } };
  return formatTypeName(stmt.CreateStmt.tableElts[0]!.ColumnDef.typeName);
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
