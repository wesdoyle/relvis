import { describe, it, expect } from 'vitest';
import { LiveExtractError, ConnectionConfigError } from '@verdant/core';
import { connectionFromConfig, describeLiveFailure } from '../server/utils/liveConnection';

describe('connectionFromConfig', () => {
  const env = {};
  it('prefers the connection object handed over by `verdant serve` (JSON string or parsed by Nuxt)', () => {
    const conn = { host: 'db.example.com', port: 5432, database: 'app', user: 'ro', sslmode: 'verify-full', sslrootcert: '/ca.pem' };
    expect(connectionFromConfig({ databaseConnection: JSON.stringify(conn), databaseUrl: 'postgres://x/y' }, env)).toEqual(conn);
    expect(connectionFromConfig({ databaseConnection: conn }, env)).toEqual(conn);
  });
  it('falls back to the URL, then to PG* variables', () => {
    expect(connectionFromConfig({ databaseUrl: 'postgres://h/d' }, env)).toEqual({ url: 'postgres://h/d' });
    expect(connectionFromConfig({}, { DATABASE_URL: 'postgres://h/e' })).toEqual({ url: 'postgres://h/e' });
    expect(connectionFromConfig({}, { PGHOST: 'h' })).toEqual({});
    expect(connectionFromConfig({}, {})).toBeNull();
  });
  it('rejects a malformed connection object', () => {
    expect(() => connectionFromConfig({ databaseConnection: '{nope' }, env)).toThrow(ConnectionConfigError);
  });
});

describe('describeLiveFailure', () => {
  it('uses the extractor\'s sanitized message, hint and target', () => {
    const e = new LiveExtractError('password authentication failed for user "ro"', 'authentication failed: check…', '28P01', { host: 'db.example.com:5432', database: 'app' });
    expect(describeLiveFailure(e, { url: 'postgres://ro:pw@db.example.com/app' })).toEqual({ message: 'password authentication failed for user "ro"', hint: 'authentication failed: check…', host: 'db.example.com:5432', database: 'app' });
  });
  it('masks other errors and falls back to the connection for the target, never the password', () => {
    const d = describeLiveFailure(new Error('bad postgres://ro:Secret-1@db.example.com/app'), { url: 'postgres://ro:Secret-1@db.example.com/app' });
    expect(JSON.stringify(d)).not.toContain('Secret-1');
    expect(d).toMatchObject({ host: 'db.example.com', database: 'app' });
    expect(d.hint).toMatch(/pg_catalog/);
  });
  it('object connections report host and database', () => {
    expect(describeLiveFailure(new Error('x'), { host: 'h', port: 6543, database: 'd', password: 'P-1' })).toMatchObject({ host: 'h:6543', database: 'd' });
  });
  it('withholds a message containing the password, and an ambiguous URL gives no target', () => {
    const d = describeLiveFailure(new Error('permission denied'), { url: 'postgres://u:9?per@db.example.com/app', password: 'per' });
    expect(d.message).toBe('error text withheld (it contained the password)');
    expect(d.host).toBeNull(); expect(d.database).toBeNull();
    expect(JSON.stringify(d)).not.toContain('db.example.com');
  });
});
