import { describe, it, expect } from 'vitest';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseConnectionString, resolveConnection, sslOptions, connectionHint, sanitizeConnectionError, connectionForChild,
  postgresOptions, ConnectionConfigError,
} from '../src/extract/live/connection.ts';

const noPgpass = { PGPASSFILE: '/nonexistent/verdant-test-pgpass' };
const tmp = () => mkdtempSync(join(tmpdir(), 'verdant-conn-'));

describe('parseConnectionString', () => {
  it('parses a postgres:// URL with userinfo, port and query', () => {
    const { fields, ignored } = parseConnectionString('postgres://al%40ice:p%40ss@db.example.com:6543/my%20db?sslmode=verify-full&sslrootcert=/ca.pem&connect_timeout=7&application_name=x');
    expect(fields).toEqual({ host: 'db.example.com', port: 6543, user: 'al@ice', password: 'p@ss', database: 'my db', sslmode: 'verify-full', sslrootcert: '/ca.pem', connectTimeoutSeconds: 7, applicationName: 'x' });
    expect(ignored).toEqual([]);
  });
  it('accepts postgresql:// and query overrides for host, dbname, user and password', () => {
    const { fields } = parseConnectionString('postgresql:///?host=/var/run/postgresql&dbname=d&user=u&password=pw&port=5433');
    expect(fields).toEqual({ host: '/var/run/postgresql', database: 'd', user: 'u', password: 'pw', port: 5433 });
  });
  it('parses bracketed IPv6 hosts', () => {
    expect(parseConnectionString('postgres://[::1]:5432/d').fields).toMatchObject({ host: '::1', port: 5432, database: 'd' });
  });
  it('reports unsupported parameters by name only', () => {
    const { ignored } = parseConnectionString('postgres://h/d?sslcert=/x&target_session_attrs=any');
    expect(ignored).toEqual(['sslcert', 'target_session_attrs']);
  });
  it('rejects multiple hosts', () => {
    expect(() => parseConnectionString('postgres://h1,h2/d')).toThrow(ConnectionConfigError);
  });
  it('parses a JDBC URL, mapping ssl=true to require', () => {
    const { fields, ignored } = parseConnectionString('jdbc:postgresql://db.example.com:5433/app?user=ro&password=s3cret&ssl=true&loginTimeout=5&ApplicationName=tool&currentSchema=x');
    expect(fields).toEqual({ host: 'db.example.com', port: 5433, database: 'app', user: 'ro', password: 's3cret', sslmode: 'require', connectTimeoutSeconds: 5, applicationName: 'tool' });
    expect(ignored).toEqual(['currentSchema']);
  });
  it('JDBC sslmode wins over ssl=true and sslrootcert passes through', () => {
    expect(parseConnectionString('jdbc:postgresql://h/d?ssl=true&sslmode=verify-full&sslrootcert=/b.pem').fields).toMatchObject({ sslmode: 'verify-full', sslrootcert: '/b.pem' });
  });
  it('JDBC NonValidatingFactory means require', () => {
    expect(parseConnectionString('jdbc:postgresql://h/d?sslfactory=org.postgresql.ssl.NonValidatingFactory').fields.sslmode).toBe('require');
  });
  it('parses libpq keyword strings with quoted values', () => {
    const { fields } = parseConnectionString(`host=db.example.com port = 5432 dbname='my db' user=ro password='it\\'s \\\\x' sslmode=verify-ca sslrootcert=/ca.pem connect_timeout=3`);
    expect(fields).toEqual({ host: 'db.example.com', port: 5432, database: 'my db', user: 'ro', password: "it's \\x", sslmode: 'verify-ca', sslrootcert: '/ca.pem', connectTimeoutSeconds: 3 });
  });
  it('uses hostaddr when host is absent', () => {
    expect(parseConnectionString('hostaddr=10.0.0.5 dbname=d').fields.host).toBe('10.0.0.5');
  });
  it('rejects invalid values without echoing the input', () => {
    expect(() => parseConnectionString('postgres://u:hunter2@h/d?sslmode=bogus')).toThrow(/sslmode/);
    try { parseConnectionString('postgres://u:hunter2@h:notaport/d'); } catch (e) { expect((e as Error).message).not.toContain('hunter2'); }
    expect(() => parseConnectionString('not a connection string')).toThrow(ConnectionConfigError);
  });
});

describe('resolveConnection precedence', () => {
  it('explicit options beat the URL, which beats PG* env vars', () => {
    const r = resolveConnection({ url: 'postgres://urluser:urlpw@urlhost:1111/urldb', host: 'opthost' }, { ...noPgpass, PGHOST: 'envhost', PGUSER: 'envuser', PGPORT: '2222', PGDATABASE: 'envdb', PGPASSWORD: 'envpw' });
    expect(r).toMatchObject({ host: 'opthost', port: 1111, user: 'urluser', database: 'urldb', passwordSource: 'url' });
    expect(r.password).toBe('urlpw');
  });
  it('falls back to PG* env vars', () => {
    const r = resolveConnection({}, { ...noPgpass, PGHOST: 'envhost', PGUSER: 'envuser', PGPORT: '2222', PGDATABASE: 'envdb', PGPASSWORD: 'envpw', PGSSLMODE: 'verify-ca', PGSSLROOTCERT: '/ca.pem', PGCONNECT_TIMEOUT: '4', PGAPPNAME: 'a' });
    expect(r).toMatchObject({ host: 'envhost', port: 2222, user: 'envuser', database: 'envdb', sslmode: 'verify-ca', sslrootcert: '/ca.pem', connectTimeoutSeconds: 4, applicationName: 'a', passwordSource: 'env' });
  });
  it('defaults: localhost, 5432, database = user, prefer for local hosts, timeouts and application name', () => {
    const r = resolveConnection({ user: 'me' }, noPgpass);
    expect(r).toMatchObject({ host: 'localhost', port: 5432, database: 'me', sslmode: 'prefer', connectTimeoutSeconds: 10, statementTimeoutSeconds: 60, applicationName: 'verdant', passwordSource: null, notices: [] });
    expect(r.password).toBeUndefined();
  });
  it('remote hosts default to verify-full with a CA and require (with a notice) without', () => {
    expect(resolveConnection({ host: 'db.example.com', user: 'u', sslrootcert: '/ca.pem' }, noPgpass).sslmode).toBe('verify-full');
    const r = resolveConnection({ host: 'db.example.com', user: 'u' }, noPgpass);
    expect(r.sslmode).toBe('require');
    expect(r.notices.join('\n')).toMatch(/--sslrootcert.*--sslmode verify-full/);
  });
  it('verify modes without a CA note the default trust store', () => {
    expect(resolveConnection({ host: 'db.example.com', user: 'u', sslmode: 'verify-full' }, noPgpass).notices.join('\n')).toMatch(/default trust store/);
  });
  it('sslrootcert=system means verify-full against the default trust store', () => {
    const r = resolveConnection({ host: 'db.example.com', user: 'u', sslrootcert: 'system' }, noPgpass);
    expect(r).toMatchObject({ sslmode: 'verify-full', sslrootcert: null });
  });
  it('Unix socket directories disable TLS', () => {
    expect(resolveConnection({ host: '/tmp', user: 'u' }, noPgpass).sslmode).toBe('disable');
  });
  it('rejects bad env values', () => {
    expect(() => resolveConnection({}, { ...noPgpass, PGPORT: 'x' })).toThrow(/PGPORT/);
  });
  it('never exposes the password through enumeration, JSON or inspection', async () => {
    const r = resolveConnection({ url: 'postgres://u:topsecret@h/d' }, noPgpass);
    expect(JSON.stringify(r)).not.toContain('topsecret');
    expect(Object.keys(r)).not.toContain('password');
    const { inspect } = await import('node:util');
    expect(inspect(r)).not.toContain('topsecret');
    expect(JSON.stringify(connectionForChild(r))).not.toContain('topsecret');
  });
  it('ignored URL parameters become a notice', () => {
    expect(resolveConnection({ url: 'postgres://h/d?sslcert=/x' }, noPgpass).notices.join('\n')).toMatch(/ignoring unsupported connection parameter.*sslcert/);
  });
});

describe('.pgpass', () => {
  const pgpass = (body: string, mode = 0o600) => { const f = join(tmp(), 'pgpass'); writeFileSync(f, body); chmodSync(f, mode); return f; };
  it('supplies the password from the first matching line, honoring wildcards and escapes', () => {
    const f = pgpass('# comment\nother:*:*:*:nope\ndb.example.com:5432:app:ro:first\\:pw\\\\x\n*:*:*:*:fallback\n');
    const r = resolveConnection({ host: 'db.example.com', database: 'app', user: 'ro' }, { PGPASSFILE: f });
    expect(r.password).toBe('first:pw\\x');
    expect(r.passwordSource).toBe('pgpass');
    expect(resolveConnection({ host: 'x', database: 'app', user: 'ro' }, { PGPASSFILE: f }).password).toBe('fallback');
  });
  it('matches localhost for Unix socket connections', () => {
    const f = pgpass('localhost:*:*:*:sock\n');
    expect(resolveConnection({ host: '/var/run/postgresql', user: 'u' }, { PGPASSFILE: f }).password).toBe('sock');
  });
  it('is not used when a password is already set', () => {
    const f = pgpass('*:*:*:*:frompass\n');
    expect(resolveConnection({ user: 'u' }, { PGPASSFILE: f, PGPASSWORD: 'fromenv' }).password).toBe('fromenv');
  });
  it('a file with group or world access is skipped with a warning', () => {
    const f = pgpass('*:*:*:*:frompass\n', 0o644);
    const r = resolveConnection({ user: 'u' }, { PGPASSFILE: f });
    expect(r.password).toBeUndefined();
    expect(r.notices.join('\n')).toMatch(/group or world access/);
  });
});

describe('TLS mapping', () => {
  const base = (sslmode: 'disable' | 'prefer' | 'require' | 'verify-ca' | 'verify-full', host = 'db.example.com') => resolveConnection({ host, user: 'u', sslmode }, noPgpass);
  it('maps each sslmode', () => {
    expect(sslOptions(base('disable'))).toBe(false);
    expect(sslOptions(base('prefer'))).toBe('prefer');
    expect(sslOptions(base('require'))).toEqual({ rejectUnauthorized: false });
    const ca = sslOptions(base('verify-ca'), 'CA') as Record<string, unknown>;
    expect(ca).toMatchObject({ ca: 'CA', rejectUnauthorized: true });
    expect((ca['checkServerIdentity'] as () => unknown)()).toBeUndefined();
    expect(sslOptions(base('verify-full'), 'CA')).toMatchObject({ ca: 'CA', rejectUnauthorized: true, servername: 'db.example.com' });
  });
  it('verify-full on an IP address sends no SNI name but still checks the address', () => {
    const o = sslOptions(base('verify-full', '10.1.2.3')) as Record<string, unknown>;
    expect(o['servername']).toBeUndefined();
    const check = o['checkServerIdentity'] as (h: string, c: unknown) => Error | undefined;
    expect(check('ignored', { subject: { CN: 'other' }, subjectaltname: 'DNS:other' })).toBeInstanceOf(Error);
  });
  it('a missing CA file is a clear error before connecting', () => {
    const r = resolveConnection({ host: 'db.example.com', user: 'u', sslrootcert: '/nonexistent/ca.pem' }, noPgpass);
    expect(() => postgresOptions(r)).toThrow(/cannot read sslrootcert file \/nonexistent\/ca\.pem/);
  });
  it('postgres.js options carry the session settings and no URL', () => {
    const r = resolveConnection({ host: 'db.example.com', user: 'u', password: 'pw', sslmode: 'require', connectTimeoutSeconds: 5 }, noPgpass);
    const o = postgresOptions(r) as Record<string, unknown>;
    expect(o).toMatchObject({ host: ['db.example.com'], port: [5432], database: 'u', username: 'u', password: 'pw', max: 1, connect_timeout: 5, ssl: { rejectUnauthorized: false } });
    expect(o['connection']).toMatchObject({ application_name: 'verdant', default_transaction_read_only: true });
  });
});

describe('errors', () => {
  const r = resolveConnection({ url: 'postgres://ro:Sup3r-Secret@db.example.com/app' }, noPgpass);
  it('sanitizes URLs and withholds text containing the literal password', () => {
    expect(sanitizeConnectionError(new Error('boom postgres://ro:Sup3r-Secret@db.example.com/app'), r)).toBe('boom postgres://***@db.example.com/app');
    const msg = sanitizeConnectionError(new Error('boom postgres://ro:Sup3r-Secret@db.example.com/app and Sup3r-Secret again'), r);
    expect(msg).not.toContain('Sup3r-Secret'); expect(msg).toMatch(/withheld/);
  });
  it.each([
    [{ code: '28P01', message: 'password authentication failed for user "ro"' }, /authentication failed/],
    [{ code: '28000', message: 'no pg_hba.conf entry for host "1.2.3.4", user "ro", database "app", no encryption' }, /requires SSL or your IP isn't allowed/],
    [{ code: 'SELF_SIGNED_CERT_IN_CHAIN', message: 'self-signed certificate in certificate chain' }, /--sslrootcert/],
    [{ code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', message: 'unable to verify the first certificate' }, /--sslrootcert/],
    [{ code: 'ERR_TLS_CERT_ALTNAME_INVALID', message: "Hostname/IP does not match certificate's altnames" }, /verify-ca|hostname/],
    [{ code: 'CONNECT_TIMEOUT', message: 'write CONNECT_TIMEOUT db.example.com:5432' }, /network, VPN.*security group/],
    [{ code: '42501', message: 'permission denied for database app' }, /CONNECT/],
    [{ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' }, /refused/],
    [{ code: '55P03', message: 'canceling statement due to lock timeout' }, /locked by another session/],
    [{ code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND' }, /not found/],
  ])('hints for %o', (err, hint) => {
    expect(connectionHint(Object.assign(new Error(err.message), { code: err.code }), r)).toMatch(hint);
  });
  it('no hint for unrelated errors', () => {
    expect(connectionHint(new Error('relation "x" does not exist'), r)).toBeNull();
  });
});

describe('fix round 1: ambiguous URLs, notices, query decoding', () => {
  const ambiguous = [
    'postgres://u:9?zz@db.example.com/app', 'postgres://u:1234/xy@db.example.com/app', 'postgres://u:p#zz@db.example.com/app',
    'jdbc:postgresql://u:9?zz@db.example.com/app', 'jdbc:postgresql://u:1234/xy@db.example.com/app',
    'jdbc:postgresql://db.example.com/app?user=u&password=Se#zz&ssl=true', 'postgres://db.example.com/app?password=a#zz',
  ];
  it.each(ambiguous)('rejects %s without echoing any part of it', (url) => {
    let err: unknown;
    try { resolveConnection({ url }, noPgpass); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(ConnectionConfigError);
    const msg = (err as Error).message;
    expect(msg).toMatch(/password appears to contain an unencoded \/ \? or #; percent-encode it/);
    for (const frag of ['zz', 'xy', '1234', 'db.example.com']) expect(msg).not.toContain(frag);
  });
  it('still accepts @ inside query values (e.g. Azure user@server) and percent-encoded passwords', () => {
    expect(parseConnectionString('postgres://h/d?user=me@corp&password=x').fields).toMatchObject({ host: 'h', user: 'me@corp' });
    expect(resolveConnection({ url: 'postgres://u:Se%40c%2Fr%23%3F%25@db.example.com/app' }, noPgpass).password).toBe('Se@c/r#?%');
  });
  it('keeps + in query values and decodes only %-sequences', () => {
    expect(parseConnectionString('postgres://h/d?user=u&password=a+b%26c').fields.password).toBe('a+b&c');
    expect(parseConnectionString('jdbc:postgresql://h/d?user=u&password=a+b').fields.password).toBe('a+b');
  });
  it('decodes percent-encoded socket hosts and treats them as local', () => {
    const r = resolveConnection({ url: 'postgres://u:pw@%2Fvar%2Frun%2Fpostgresql/app' }, noPgpass);
    expect(r).toMatchObject({ host: '/var/run/postgresql', sslmode: 'disable', notices: [] });
  });
  it('notes, by key name only: hostaddr dropped, JDBC userinfo ignored, sslrootcert unused', () => {
    const kw = resolveConnection({ url: 'host=db.example.com hostaddr=10.9.8.7 dbname=d sslmode=verify-full' }, noPgpass);
    expect(kw.host).toBe('db.example.com');
    expect(kw.notices.join('\n')).toMatch(/hostaddr is ignored because host is given/);
    expect(kw.notices.join('\n')).not.toContain('10.9.8.7');
    const jdbc = resolveConnection({ url: 'jdbc:postgresql://u:Jdbc-Pw-1@db.example.com/app?sslmode=require' }, noPgpass);
    expect(jdbc.password).toBeUndefined(); expect(jdbc.user).not.toBe('u');
    expect(jdbc.notices.join('\n')).toMatch(/user:password@ part is ignored/);
    expect(jdbc.notices.join('\n')).not.toContain('Jdbc-Pw-1');
    const req = resolveConnection({ host: 'db.example.com', user: 'u', sslrootcert: '/ca.pem', sslmode: 'require' }, noPgpass);
    expect(req.notices.join('\n')).toMatch(/sslrootcert is not used with sslmode=require/);
  });
  it('an empty password option counts as none and falls through to PGPASSWORD', () => {
    const r = resolveConnection({ user: 'u', password: '' }, { ...noPgpass, PGPASSWORD: 'EnvPw' });
    expect(r.password).toBe('EnvPw'); expect(r.passwordSource).toBe('env');
  });
  it('withholds an error text that contains the password instead of replacing it in place', () => {
    const r = resolveConnection({ host: 'h', user: 'u', password: 'per' }, noPgpass);
    const msg = sanitizeConnectionError(Object.assign(new Error('permission denied for table pg_rewrite'), { code: '42501' }), r);
    expect(msg).toBe('error text withheld (it contained the password); code 42501');
    expect(sanitizeConnectionError(new Error('permission denied'), r)).toBe('error text withheld (it contained the password); Error');
    expect(sanitizeConnectionError(new Error('relation "x" does not exist'), r)).toBe('relation "x" does not exist');
  });
});

describe('fix round 2: ambiguous ?k=v passwords, counted notices', () => {
  const pws = ['12?b=c', '12/a?b=c', '?dbname=x', '9?host=evil', '/x?y=z', '12?k=v&k2=v2'];
  const forms: [string, (p: string) => string][] = [
    ['postgres', (p) => `postgres://ro:${p}@db.example.com:5432/app?sslmode=require`],
    ['jdbc', (p) => `jdbc:postgresql://ro:${p}@db.example.com:5432/app?sslmode=require`],
  ];
  for (const [form, f] of forms) {
    it.each(pws)(`${form}: rejects password %s without echoing it`, (pw) => {
      let err: unknown;
      try { resolveConnection({ url: f(pw) }, noPgpass); } catch (e) { err = e; }
      expect(err).toBeInstanceOf(ConnectionConfigError);
      const msg = (err as Error).message;
      expect(msg).toMatch(/percent-encode it/);
      for (const frag of ['evil', 'dbname', 'db.example.com', 'k2', '12']) expect(msg).not.toContain(frag);
    });
  }
  it('rejects a URL with an @ after the authority as ambiguous', () => {
    expect(() => parseConnectionString('postgres://127.0.0.1:12?b=c@db.example.invalid/app')).toThrow(ConnectionConfigError);
  });
  it.each([
    'postgres://h/db?user=me@corp',
    'postgres://h/db?user=me@corp&sslmode=require',
    'postgres://h/db?user=me@corp&sslrootcert=/ca.pem&password=x',
    'jdbc:postgresql://h/db?user=me@corp&sslmode=require',
  ])('keeps @ in a user value working: %s', (url) => {
    expect(parseConnectionString(url).fields.user).toBe('me@corp');
  });
  it('counts unsupported parameters instead of naming them when the string carries a password', () => {
    const withPw = resolveConnection({ url: 'postgres://h/app?user=ro&password=Ab&Zq9tail&other=1' }, noPgpass);
    expect(withPw.notices.join('\n')).toMatch(/ignoring 2 unsupported connection parameter\(s\)/);
    expect(withPw.notices.join('\n')).not.toContain('Zq9tail');
    const userinfo = resolveConnection({ url: 'jdbc:postgresql://h/app?user=ro&password=Ab&Zq9tail' }, noPgpass);
    expect(userinfo.notices.join('\n')).not.toContain('Zq9tail');
    expect(resolveConnection({ url: 'postgres://h/app?user=ro&Zq9tail=1' }, noPgpass).notices.join('\n')).toMatch(/: Zq9tail/);
  });
});

