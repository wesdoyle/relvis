import { describe, it, expect } from 'vitest';
import { connectionTarget } from '../server/utils/connectionTarget';

describe('connectionTarget', () => {
  it('URL form: host (with port) and database, nothing else', () => {
    expect(connectionTarget('postgres://alice:s3cret@db.example.com:5433/sales?sslmode=require')).toEqual({ host: 'db.example.com:5433', database: 'sales' });
    expect(connectionTarget('postgresql://db.internal/app')).toEqual({ host: 'db.internal', database: 'app' });
    expect(connectionTarget('postgres://u@[::1]:5432/x%20y')).toEqual({ host: '[::1]:5432', database: 'x y' });
  });
  it('URL form: host and dbname query parameters take precedence (libpq semantics)', () => {
    expect(connectionTarget('postgresql:///mydb?host=/var/run/postgresql')).toEqual({ host: '/var/run/postgresql', database: 'mydb' });
    expect(connectionTarget('postgresql://h/one?dbname=two')).toEqual({ host: 'h', database: 'two' });
  });
  it('URL form without host or database gives nulls', () => {
    expect(connectionTarget('postgres://')).toEqual({ host: null, database: null });
  });
  it('keyword form: host, port, dbname, including quoted values', () => {
    expect(connectionTarget("host=localhost port=5432 dbname=pagila user=bob password=hunter2")).toEqual({ host: 'localhost:5432', database: 'pagila' });
    expect(connectionTarget("dbname = 'my db' host='a\\'b' password='x y'")).toEqual({ host: "a'b", database: 'my db' });
    expect(connectionTarget('user=bob password=pw')).toEqual({ host: null, database: null });
  });
  it('garbage gives nulls rather than throwing', () => {
    expect(connectionTarget('postgres://u:p@h1:5432,h2:5432/db')).toEqual({ host: null, database: null });
    expect(connectionTarget('')).toEqual({ host: null, database: null });
  });
  it('credentials never appear in the output', () => {
    const inputs = [
      'postgres://alice:s3cretpw@db.example.com:5433/sales',
      'postgresql://alice:s3cretpw@h/d?password=s3cretpw&user=alice',
      "host=h dbname=d user=alice password='s3cretpw'",
      'postgres://alice:s3cretpw@bad host/d',
    ];
    for (const i of inputs) { const out = JSON.stringify(connectionTarget(i)); expect(out).not.toContain('s3cretpw'); expect(out).not.toContain('alice'); }
  });
  it('any URL scheme goes through the URL parser, so query credentials never leak', () => {
    const out = connectionTarget('pg://alice:s3cretpw@db/sales?host=h&password=s3cretpw');
    expect(out).toEqual({ host: 'db', database: 'sales' });
    expect(JSON.stringify(out)).not.toContain('s3cretpw');
    expect(connectionTarget('jdbc+pg://u:s3cretpw@db:5/a/b?password=s3cretpw')).toEqual({ host: 'db:5', database: 'a' });
    expect(connectionTarget('postgres://u:s3cretpw@db/sales?host=h&password=s3cretpw')).toEqual({ host: 'h', database: 'sales' });
  });
  it('a quoted keyword password containing host= never leaks', () => {
    const out = connectionTarget("password='a host=leak' host=real dbname=d");
    expect(out).toEqual({ host: 'real', database: 'd' });
    expect(JSON.stringify(connectionTarget("password='a host=leak'"))).not.toContain('leak');
  });
  it('decodes percent-encoded socket hosts and reads JDBC URLs', () => {
    expect(connectionTarget('postgres://u:pw@%2Fvar%2Frun%2Fpostgresql/app')).toEqual({ host: '/var/run/postgresql', database: 'app' });
    expect(connectionTarget('jdbc:postgresql://db.example.com:5433/app?user=u&password=p')).toEqual({ host: 'db.example.com:5433', database: 'app' });
  });
});

