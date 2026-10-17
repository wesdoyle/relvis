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
