import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractDump, buildDocumentFromCatalog } from '../src/index.ts';
import { neighborhood } from '../src/query/neighborhood.ts';
import { shortestPaths } from '../src/query/paths.ts';

const docP = extractDump(readFileSync(new URL('../fixtures/tiny-schema.sql', import.meta.url), 'utf8')).then(buildDocumentFromCatalog);
const base = { cap: 40, hidden: new Set<string>(), includeAudit: true, collapseJunctions: false };

describe('neighborhood', () => {
  it('depth 1 around users includes direct neighbours only', async () => {
    const n = neighborhood(await docP, 'app.users', { ...base, depth: 1 });
    expect(n.tables.sort()).toEqual(['app.memberships', 'app.profiles', 'app.tasks', 'app.teams', 'app.users']);
  });
  it('depth 2 reaches projects via teams/tasks', async () => {
    const n = neighborhood(await docP, 'app.users', { ...base, depth: 2 });
    expect(n.tables).toContain('app.projects');
  });
  it('excluding audit drops teams entirely (both of its FKs to users are audit)', async () => {
    const n = neighborhood(await docP, 'app.users', { ...base, depth: 1, includeAudit: false });
    const ids = n.relationships.map((r) => r.id);
    expect(ids).not.toContain('app.teams.teams_created_by_fk');
    expect(ids).not.toContain('app.teams.teams_owner_fk');
    expect([...n.tables].sort()).toEqual(['app.memberships', 'app.profiles', 'app.tasks', 'app.users']);
  });
  it('collapsing junctions removes memberships and adds a junction edge', async () => {
    const n = neighborhood(await docP, 'app.users', { ...base, depth: 1, collapseJunctions: true });
    expect(n.tables).not.toContain('app.memberships');
    expect(n.junctionEdges).toEqual([{ junction: 'app.memberships', left: 'app.users', right: 'app.teams' }]);
  });
  it('cap keeps the most important neighbours and reports the rest', async () => {
    const n = neighborhood(await docP, 'app.users', { ...base, depth: 1, cap: 2 });
    expect(n.tables).toHaveLength(2);
    expect(n.truncated['app.users']).toBe(3);
  });
  it('hidden tables are skipped and not traversed through', async () => {
    const n = neighborhood(await docP, 'app.users', { ...base, depth: 2, hidden: new Set(['app.teams', 'app.tasks']) });
    expect(n.tables).not.toContain('app.projects');
  });
});

describe('shortestPaths', () => {
  it('without audit edges users → projects has one two-hop route via tasks', async () => {
    const paths = shortestPaths(await docP, 'app.users', 'app.projects', { includeAudit: false, max: 5 });
    expect(paths).toHaveLength(1);
    expect(paths[0]!.map((r) => r.id)).toEqual(['app.tasks.tasks_assignee_fk', 'app.tasks.tasks_project_fk']);
  });
  it('with audit edges users → projects has three two-hop routes (tasks, plus teams via owner and created_by)', async () => {
    const paths = shortestPaths(await docP, 'app.users', 'app.projects', { includeAudit: true, max: 5 });
    expect(paths).toHaveLength(3);
    expect(paths.every((p) => p.length === 2)).toBe(true);
  });
  it('returns [] when unreachable', async () => {
    const doc = await docP;
    expect(shortestPaths(doc, 'app.users', 'app.open_tasks', { includeAudit: true, max: 5 })).toEqual([]);
  });
});
