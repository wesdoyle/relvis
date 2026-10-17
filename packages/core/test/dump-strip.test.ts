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
