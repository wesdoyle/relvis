import type { Column, Table } from '@verdant/core/browser';
export const HEADER_H = 34, ROW_H = 22, CHAR_W = 7.4, PAD_X = 28, MIN_W = 190, MAX_W = 360, FOLD_AFTER = 20, STUB = 14, GLYPH_W = 18;

/** Box size for a table. `showSchema` counts the "schema." prefix drawn before the name so widths stay deterministic. */
export function tableSize(table: Table, columns: Column[], opts: { folded: boolean; showSchema?: boolean }) {
  const fold = opts.folded && columns.length > FOLD_AFTER;
  const shownColumns = fold ? columns.slice(0, FOLD_AFTER) : columns;
  const foldedCount = fold ? columns.length - FOLD_AFTER : 0;
  const rowLen = Math.max((opts.showSchema ? table.schema.length + 1 : 0) + table.name.length + 4, ...shownColumns.map((c) => c.name.length + 2 + c.type.length));
  const width = Math.round(Math.min(MAX_W, Math.max(MIN_W, rowLen * CHAR_W + PAD_X + GLYPH_W)));
  const height = HEADER_H + (shownColumns.length + (fold ? 1 : 0)) * ROW_H;
  return { width, height, shownColumns, foldedCount };
}
export function rowCenterY(index: number): number { return HEADER_H + index * ROW_H + ROW_H / 2; }
