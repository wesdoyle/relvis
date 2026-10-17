import { sliceClause } from './source.ts';

interface StringNode { String: { sval: string } }
interface AConst { ival?: { ival?: number }; sval?: { sval?: string }; fval?: { fval?: string }; boolval?: { boolval?: boolean }; location?: number }
type TypmodNode = { A_Const?: AConst; ColumnRef?: { fields: Array<Partial<StringNode>>; location?: number } } & Record<string, { location?: number } | undefined>;
export interface TypeName { names: StringNode[]; typmods?: TypmodNode[]; arrayBounds?: unknown[]; typemod?: number }

/**
 * One type modifier rendered by node kind. With `source` (the UTF-8 dump text), identifiers keep their source spelling
 * (PostGIS `Point`; the parser lowercases it) and unknown node kinds are sliced from the source.
 */
function formatModifier(m: TypmodNode, source?: Buffer): string {
  const k = m.A_Const;
  if (k) {
    if (k.ival) return String(k.ival.ival ?? 0);
    if (k.sval) return k.sval.sval ?? '';
    if (k.fval) return k.fval.fval ?? '';
    if (k.boolval) return String(k.boolval.boolval ?? false);
  }
  if (m.ColumnRef) {
    const loc = m.ColumnRef.location;
    if (source && loc !== undefined && loc >= 0) return sliceClause(source, loc);
    return m.ColumnRef.fields.map((f) => f.String?.sval ?? '*').join('.');
  }
  const node = Object.values(m)[0];
  if (source && node?.location !== undefined && node.location >= 0) return sliceClause(source, node.location);
  throw new Error(`unsupported type modifier ${Object.keys(m)[0] ?? '(empty)'}`);
}

const CATALOG_NAMES: Record<string, string> = {
  int4: 'integer', int2: 'smallint', int8: 'bigint', float4: 'real', float8: 'double precision', bool: 'boolean',
  varchar: 'character varying', bpchar: 'character', numeric: 'numeric', timestamptz: 'timestamp with time zone',
  timestamp: 'timestamp without time zone', time: 'time without time zone', timetz: 'time with time zone',
  interval: 'interval', bit: 'bit', varbit: 'bit varying',
};
// Types whose precision/typmod is printed before the "with/without time zone" suffix.
const SUFFIXED = new Set(['timestamptz', 'timestamp', 'time', 'timetz']);

export function formatTypeName(t: TypeName, source?: Buffer): string {
  const parts = t.names.map((n) => n.String.sval);
  const mods = (t.typmods ?? []).map((m) => formatModifier(m, source));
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
