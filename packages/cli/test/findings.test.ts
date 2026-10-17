import { describe, it, expect, beforeAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument, buildDocumentFromCatalog } from '@flowerd/core';
import { dockerAvailable, usePostgres } from '../../core/test/helpers/docker-pg.ts';

const bin = fileURLToPath(new URL('../bin/flowerd.mjs', import.meta.url));
const tinySql = fileURLToPath(new URL('../../core/fixtures/tiny-schema.sql', import.meta.url));
const tinyDoc = parseDocument(JSON.parse(readFileSync(new URL('../../core/fixtures/tiny.json', import.meta.url), 'utf8')));
const env = { ...process.env }; delete env['DATABASE_URL'];
const run = (...args: string[]) => spawnSync('node', [bin, ...args], { encoding: 'utf8', env });
let docPath = ''; let doc: ReturnType<typeof buildDocumentFromCatalog>;

beforeAll(() => {
  const stats = {
    context: { collectedAt: '2026-10-16T00:00:00Z', statsReset: '2026-03-18T00:00:00Z', serverStartedAt: '2026-09-01T00:00:00Z', inRecovery: false, serverVersionNum: 160004 },
    tables: Object.fromEntries(tinyDoc.catalog.tables.filter((t) => t.kind === 'table').map((t) => [t.id, { seqScan: t.id === 'app.users' ? 5 : 0, idxScan: 0, lastSeqScan: null, lastIdxScan: null, insertedRows: 0, updatedRows: 0, deletedRows: 0, liveRows: 1, deadRows: 0, modifiedSinceAnalyze: 0, lastVacuum: null, lastAutovacuum: null, lastAnalyze: null, lastAutoanalyze: null }])),
    indexes: {}, columns: {},
  };
  doc = buildDocumentFromCatalog(tinyDoc.catalog, {}, stats);
  docPath = join(mkdtempSync(join(tmpdir(), 'flowerd-findings-')), 'doc.json');
  writeFileSync(docPath, JSON.stringify(doc));
});

describe('flowerd findings', () => {
  it('text output', () => {
    const r = run('findings', '--schema', docPath);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('Unused tables');
    expect(r.stdout).toContain('Usage counters cover 212 days');
  });
  it('markdown output for the fixture', () => {
    const r = run('findings', '--schema', docPath, '--format', 'md');
    expect(r.status).toBe(0);
    expect(r.stdout).toMatchSnapshot();
  });
  it('json equals the document findings', () => {
    const r = run('findings', '--schema', docPath, '--format', 'json');
    expect(JSON.parse(r.stdout)).toEqual(doc.analysis.findings.filter((f) => f.category === 'cleanup'));
  });
  it('rejects a bad --min-severity', () => {
    const r = run('findings', '--schema', docPath, '--min-severity', 'bogus');
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/invalid --min-severity/);
  });
});

describe('flowerd extract stats flags', () => {
  it('dump extraction has no stats', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'flowerd-x-')), 'out.json');
    const r = run('extract', '--dump', tinySql, '-o', out);
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(readFileSync(out, 'utf8')).stats).toBeUndefined();
  });
  it('warns that stats flags have no effect on a dump', () => {
    const r = run('extract', '--dump', tinySql, '--no-stats', '--min-window-days', '10');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/notice: --no-stats, --unused-days and --min-window-days have no effect on dump extraction/);
    expect(run('extract', '--dump', tinySql).stderr).not.toMatch(/no effect/);
  });
  it('warns for --dump --no-stats alone', () => {
    const r = run('extract', '--dump', tinySql, '--no-stats');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/notice: --no-stats, --unused-days and --min-window-days have no effect on dump extraction/);
  });
  it('rejects --unused-days 0', () => {
    const r = run('extract', '--dump', tinySql, '--unused-days', '0');
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/--unused-days/);
  });
});

describe.skipIf(!dockerAvailable())('flowerd extract --no-stats against a live database', () => {
  const pg = usePostgres();
  it('collects stats by default and none with --no-stats', () => {
    const url = pg.database([tinySql]);
    const dir = mkdtempSync(join(tmpdir(), 'flowerd-nostats-'));
    const withStats = run('extract', '--url', url, '-o', join(dir, 'with.json'));
    expect(withStats.status, withStats.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'with.json'), 'utf8')).stats).toBeDefined();
    const without = run('extract', '--url', url, '--no-stats', '-o', join(dir, 'without.json'));
    expect(without.status, without.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'without.json'), 'utf8')).stats).toBeUndefined();
  });
});
