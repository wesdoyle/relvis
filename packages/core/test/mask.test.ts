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
  it('masks quoted key=value passwords, including escapes and spaces', () => {
    expect(maskCredentials("host=h password='it\\'s a s3cret' dbname=d")).toBe('host=h password=*** dbname=d');
    expect(maskCredentials("password = 'p w' sslpassword='x\\\\'")).toBe('password = *** sslpassword=***');
    expect(maskCredentials("password='unterminated secret")).not.toContain('unterminated');
  });
  it('masks URL userinfo whose password contains spaces', () => {
    expect(maskCredentials('connect to postgres://u:Sec ret@host:5432/db failed')).toBe('connect to postgres://***@host:5432/db failed');
  });
  it('does not swallow the host when there is no userinfo', () => {
    expect(maskCredentials('postgres://host:5432/db failed for user x@corp')).toBe('postgres://host:5432/db failed for user x@corp');
  });
  it('masks a bare backslash-escaped value whole', () => {
    expect(maskCredentials('host=h password=Se\\ cr dbname=d')).toBe('host=h password=*** dbname=d');
  });
  it('does not over-mask a URL without userinfo followed later by an @', () => {
    const m = 'could not connect to postgres://db.example.com:5432 (user ro@corp)';
    expect(maskCredentials(m)).toBe(m);
  });
  it('leaves other messages unchanged', () => {
    expect(maskCredentials('relation "x" does not exist')).toBe('relation "x" does not exist');
  });
});
