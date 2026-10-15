import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractDump, analyze, buildDocumentFromCatalog, parseDocument } from '../src/index.ts';

const tiny = readFileSync(new URL('../fixtures/tiny-schema.sql', import.meta.url), 'utf8');

describe('analyze(tiny)', () => {
  it('finds the expected structures', async () => {
    const a = analyze(await extractDump(tiny));
    expect(a.junctions).toEqual([{ table: 'app.memberships', left: 'app.users', right: 'app.teams', leftConstraint: 'app.memberships.memberships_user_fk', rightConstraint: 'app.memberships.memberships_team_fk' }]);
    expect(a.relationships.find((r) => r.id === 'app.profiles.profiles_user_fk')?.fromCardinality).toBe('one');
    expect(a.relationships.find((r) => r.id === 'app.teams.teams_created_by_fk')?.audit).toBe(true);
    expect(a.relationships.find((r) => r.id === 'app.tasks.tasks_assignee_fk')?.fromOptional).toBe(true);
    expect(a.relationships.find((r) => r.id === 'app.projects.projects_parent_fk')).toMatchObject({ from: 'app.projects', to: 'app.projects' });
    expect(a.hubs).toEqual([]);
    expect(a.clusters.map((c) => c.id)).toEqual(['app']);
    expect(a.importance['app.users']!).toBeGreaterThan(a.importance['app.open_tasks']!);
  });
  it('document round-trips through validation', async () => {
    const doc = buildDocumentFromCatalog(await extractDump(tiny));
    expect(parseDocument(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
  });
});
