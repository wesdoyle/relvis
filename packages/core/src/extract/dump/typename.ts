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
