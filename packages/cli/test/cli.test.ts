import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { maskCredentials } from '../src/io.ts';

const bin = fileURLToPath(new URL('../bin/flowerd.mjs', import.meta.url));
const tiny = fileURLToPath(new URL('../../core/fixtures/tiny-schema.sql', import.meta.url));
const cleanEnv = (extra: Record<string, string> = {}) => {
  const env = { ...process.env };
  delete env['DATABASE_URL'];
  return { ...env, ...extra };
};
const run = (...args: string[]) => spawnSync('node', [bin, ...args], { encoding: 'utf8', env: cleanEnv() });

describe('flowerd extract', () => {
  it('writes a document from a dump', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'flowerd-')), 'schema.json');
    const r = run('extract', '--dump', tiny, '-o', out);
    expect(r.status, r.stderr).toBe(0);
    const doc = JSON.parse(readFileSync(out, 'utf8'));
    expect(doc.version).toBe(1); expect(doc.catalog.tables).toHaveLength(7); expect(doc.analysis.junctions).toHaveLength(1);
  });
  it('fails with line number on a bad dump', () => {
    const bad = join(mkdtempSync(join(tmpdir(), 'flowerd-')), 'bad.sql');
    writeFileSync(bad, 'CREATE TABLE a (x int);\nCREATE TABLE b (;\n');
    const r = run('extract', '--dump', bad);
    expect(r.status).toBe(2); expect(r.stderr).toMatch(/line 2/);
  });
  it('requires exactly one of --url/--dump', () => {
    expect(run('extract').status).toBe(2);
  });
});
describe('flowerd extract options', () => {
  it('--dump works when DATABASE_URL is set', () => {
    const r = spawnSync('node', [bin, 'extract', '--dump', tiny], { encoding: 'utf8', env: cleanEnv({ DATABASE_URL: 'postgres://u:p@h/db' }) });
    expect(r.status, r.stderr).toBe(0);
  });
  it('rejects --url with --dump', () => {
    const r = run('extract', '--url', 'x', '--dump', tiny);
    expect(r.status).toBe(2); expect(r.stderr).toMatch(/exactly one/);
  });
  it('rejects an invalid --audit-pattern', () => {
    const r = run('extract', '--dump', tiny, '--audit-pattern', '(');
    expect(r.status).toBe(2); expect(r.stderr).toMatch(/invalid --audit-pattern/);
  });
  it.each(['abc', '0', '1.5'])('rejects --hub-threshold %s', (v) => {
    const r = run('extract', '--dump', tiny, '--hub-threshold', v);
    expect(r.status).toBe(2); expect(r.stderr).toMatch(/invalid --hub-threshold/);
  });
});
describe('maskCredentials', () => {
  it('masks passwords containing @', () => {
    expect(maskCredentials('connect failed postgres://us:p@ss@host:5432/db')).toBe('connect failed postgres://***@host:5432/db');
  });
});
describe('flowerd analyze', () => {
  it('prints a summary', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'flowerd-')), 'schema.json');
    run('extract', '--dump', tiny, '-o', out);
    const r = run('analyze', '--schema', out);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/Clusters \(1\)/); expect(r.stdout).toMatch(/junction.*app\.memberships/i);
  });
});
