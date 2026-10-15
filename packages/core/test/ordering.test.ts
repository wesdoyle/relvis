import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { extractDump, analyze, neighborhood, buildDocument, compareStrings } from '../src/index.ts';

const SQL = `CREATE TABLE public.zz (id integer PRIMARY KEY);
CREATE TABLE public."Zed" (id integer PRIMARY KEY, zz_id integer REFERENCES public.zz(id));
CREATE TABLE public.ab (id integer PRIMARY KEY, zz_id integer REFERENCES public.zz(id));
CREATE TABLE public.aa_x (id integer PRIMARY KEY, zz_id integer REFERENCES public.zz(id));
`;
const EXPECTED = ['public.Zed', 'public.aa_x', 'public.ab', 'public.zz'];

async function orders() {
  const c = await extractDump(SQL);
  const a = analyze(c);
  const n = neighborhood(buildDocument(c, a), 'public.zz', { depth: 1, cap: 10, hidden: new Set(), includeAudit: true, collapseJunctions: false });
  return {
    tables: c.tables.map((t) => t.id),
    columns: [...new Set(c.columns.map((x) => x.table))],
    relationships: a.relationships.map((r) => r.from),
    cluster: a.clusters[0]!.tables,
    // equal importance (degree 1, no rows): ties break by id
    neighbours: n.tables.slice(1),
  };
}

describe('ordering is code-unit order, independent of locale', () => {
  it('compareStrings orders by UTF-16 code unit', () => {
    expect(['public.zz', 'public.ab', 'public.Zed', 'public.aa_x'].sort(compareStrings)).toEqual(EXPECTED);
  });
  it('extraction, analysis and queries use code-unit order', async () => {
    const o = await orders();
    expect(o.tables).toEqual(EXPECTED);
    expect(o.columns).toEqual(EXPECTED);
    expect(o.relationships).toEqual(['public.Zed', 'public.aa_x', 'public.ab']);
    expect(o.cluster).toEqual(EXPECTED);
    expect(o.neighbours).toEqual(['public.Zed', 'public.aa_x', 'public.ab']);
  });
  it('a child process under a different LANG produces the same order', () => {
    const script = fileURLToPath(new URL('./helpers/print-order.ts', import.meta.url));
    const run = (lang: string) => spawnSync(process.execPath, ['--import', 'tsx', script], { env: { ...process.env, LANG: lang, LC_ALL: lang }, encoding: 'utf8' });
    const sv = run('sv_SE.UTF-8'); const c = run('C');
    expect(sv.status, sv.stderr).toBe(0);
    expect(JSON.parse(sv.stdout)).toEqual(EXPECTED);
    expect(JSON.parse(c.stdout)).toEqual(EXPECTED);
  });
});
