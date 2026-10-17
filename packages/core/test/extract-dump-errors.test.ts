import { describe, it, expect, vi } from 'vitest';

// Make the walker throw on one statement to prove the extractor reports where it failed.
vi.mock('../src/extract/dump/walk.ts', async (orig) => {
  const m = await orig<typeof import('../src/extract/dump/walk.ts')>();
  return { ...m, walkStatement: (w: Parameters<typeof m.walkStatement>[0], stmt: Record<string, unknown>, text: string) => {
    if (text.includes('boom')) throw new TypeError("Cannot read properties of undefined (reading 'ival')");
    m.walkStatement(w, stmt, text);
  } };
});

const { extractDump, DumpParseError } = await import('../src/extract/dump/index.ts');

describe('extractDump: walker exceptions', () => {
  it('surface as DumpParseError with the statement and its 1-based start line', async () => {
    const sql = 'CREATE TABLE ok (a int);\n\n-- comment\nCREATE TABLE boom (\n  a int\n);\nCREATE TABLE after (a int);\n';
    const err = await extractDump(sql).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DumpParseError);
    expect(err).toMatchObject({ line: 4, statement: 'CREATE TABLE boom (\n  a int\n);' });
    expect((err as Error).message).toMatch(/^could not interpret statement: .*reading 'ival'.* \(line 4\)/);
  });
});
