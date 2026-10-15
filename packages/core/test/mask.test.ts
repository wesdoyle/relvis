import { describe, it, expect } from 'vitest';
import { maskCredentials } from '../src/util/mask.ts';

describe('maskCredentials', () => {
  it('masks passwords containing @', () => {
    expect(maskCredentials('postgres://u:p@ss@host/db')).toBe('postgres://***@host/db');
  });
  it('masks passwords containing /', () => {
    expect(maskCredentials('postgres://u:pa/ss@host/db')).toBe('postgres://***@host/db');
  });
  it('masks within a message', () => {
    expect(maskCredentials('connect to postgres://u:secret@host:5432/db failed')).toBe('connect to postgres://***@host:5432/db failed');
  });
  it('masks key=value passwords', () => {
    expect(maskCredentials('host=h password=hunter2 sslpassword=x')).toBe('host=h password=*** sslpassword=***');
  });
  it('leaves other messages unchanged', () => {
    expect(maskCredentials('relation "x" does not exist')).toBe('relation "x" does not exist');
  });
});
