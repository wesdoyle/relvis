import { describe, it, expect } from 'vitest';
import { schemaAllowed, resolveOptions } from '../src/extract/options.ts';
describe('schemaAllowed', () => {
  it('excludes system schemas always', () => {
    expect(schemaAllowed('pg_catalog', {})).toBe(false);
    expect(schemaAllowed('pg_toast_temp_1', {})).toBe(false);
    expect(schemaAllowed('pg_temp_3', {})).toBe(false);
  });
  it('honours include and exclude', () => {
    expect(schemaAllowed('app', { includeSchemas: ['app'] })).toBe(true);
    expect(schemaAllowed('auth', { includeSchemas: ['app'] })).toBe(false);
    expect(schemaAllowed('auth', { excludeSchemas: ['auth'] })).toBe(false);
    expect(schemaAllowed('public', {})).toBe(true);
  });
  it('resolveOptions fills arrays', () => {
    expect(resolveOptions({})).toEqual({ includeSchemas: [], excludeSchemas: [] });
  });
});
