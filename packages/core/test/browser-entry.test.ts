import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const FORBIDDEN = [/^node:/, /^postgres$/, /^libpg-query$/, /^pgsql-deparser$/, /^graphology-communities-louvain$/];

/** Every file reachable from `entry` through relative imports, with the bare specifiers each one imports. */
function moduleGraph(entry: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const queue = [entry];
  while (queue.length) {
    const file = queue.shift()!;
    if (out.has(file)) continue;
    const src = readFileSync(file, 'utf8');
    const specs = [...src.matchAll(/(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]/g)].map((m) => m[1] ?? m[2] ?? m[3]!);
    out.set(file, specs.filter((s) => !s.startsWith('.')));
    for (const s of specs.filter((x) => x.startsWith('.'))) queue.push(resolve(dirname(file), s));
  }
  return out;
}

describe('@verdant/core/browser entry', () => {
  const entry = fileURLToPath(new URL('../src/browser.ts', import.meta.url));
  it('exists and is exported from package.json', () => {
    expect(existsSync(entry)).toBe(true);
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(pkg.exports['./browser']).toBe('./src/browser.ts');
  });
  it('reaches no Node-only module', () => {
    const graph = moduleGraph(entry);
    const offenders = [...graph].flatMap(([file, specs]) => specs.filter((s) => FORBIDDEN.some((f) => f.test(s))).map((s) => `${file} imports ${s}`));
    expect(offenders).toEqual([]);
    expect(graph.size).toBeGreaterThan(3);
  });
  it('exports the browser-safe API', async () => {
    const m = await import('../src/browser.ts');
    for (const name of ['parseDocument', 'emptyAnalysis', 'neighborhood', 'shortestPaths', 'compareStrings', 'compareFindings', 'maskCredentials', 'SchemaDocumentSchema', 'partitionRoots', 'statsWindow', 'rolledUpTableStats', 'createContext', 'renderMarkdown', 'buildSearchIndex', 'search']) expect(m, name).toHaveProperty(name);
    expect(m).not.toHaveProperty('buildDocument');
    expect(m).not.toHaveProperty('fingerprint');
    expect(m).not.toHaveProperty('cleanupFindings');
  });
});
