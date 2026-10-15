/**
 * Text of the clause starting at byte offset `start` in the UTF-8 dump source, up to (not including) the next
 * `,`, `)` or `;` at parenthesis depth zero. Quoted literals and identifiers are skipped.
 */
export function sliceClause(source: Buffer, start: number): string {
  let depth = 0; let quote: number | null = null; let end = start;
  for (; end < source.length; end++) {
    const ch = source[end]!;
    if (quote !== null) { if (ch === quote) quote = null; continue; }
    if (ch === 0x27 || ch === 0x22) quote = ch; // ' or "
    else if (ch === 0x28) depth++; // (
    else if (ch === 0x29) { if (depth === 0) break; depth--; } // )
    else if ((ch === 0x2c || ch === 0x3b) && depth === 0) break; // , or ;
  }
  return source.subarray(start, end).toString('utf8').trim();
}
