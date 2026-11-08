import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { extractDump, buildDocumentFromCatalog, parseDocument } from '../src/index.ts';
import { neighborhood } from '../src/query/neighborhood.ts';
import { shortestPaths } from '../src/query/paths.ts';
import { makeCatalog } from './helpers/catalog.ts';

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
  it('a junction focus is drawn as a normal table when junctions are collapsed', async () => {
    const n = neighborhood(await docP, 'app.memberships', { ...base, depth: 1, collapseJunctions: true });
    expect([...n.tables].sort()).toEqual(['app.memberships', 'app.teams', 'app.users']);
    expect(n.relationships.map((r) => r.id)).toEqual(expect.arrayContaining(['app.memberships.memberships_team_fk', 'app.memberships.memberships_user_fk']));
    expect(n.junctionEdges).toEqual([]);
  });
  it('a hidden focus is still returned with its neighbours', async () => {
    const n = neighborhood(await docP, 'app.profiles', { ...base, depth: 1, hidden: new Set(['app.profiles']) });
    expect([...n.tables].sort()).toEqual(['app.profiles', 'app.users']);
    expect(n.relationships.map((r) => r.id)).toEqual(['app.profiles.profiles_user_fk']);
  });
  it('a junction that is the target of an FK is not collapsed', async () => {
    const sql = readFileSync(new URL('../fixtures/tiny-schema.sql', import.meta.url), 'utf8')
      + 'CREATE TABLE app.membership_notes (id integer PRIMARY KEY, user_id integer, team_id integer, CONSTRAINT notes_membership_fk FOREIGN KEY (user_id, team_id) REFERENCES app.memberships(user_id, team_id));\n';
    const doc = buildDocumentFromCatalog(await extractDump(sql));
    expect(doc.analysis.junctions.map((j) => j.table)).toEqual(['app.memberships']);
    const n = neighborhood(doc, 'app.users', { ...base, depth: 1, collapseJunctions: true });
    expect(n.tables).toContain('app.memberships');
    expect(n.junctionEdges).toEqual([]);
  });
});

describe('neighborhood views', () => {
  it('includeViews links views and the tables they reference', async () => {
    const doc = await docP;
    const sorted = (n: { tables: string[] }) => [...n.tables].sort();
    expect(neighborhood(doc, 'app.tasks', { ...base, depth: 1, includeViews: true }).tables).toContain('app.open_tasks');
    const v = sorted(neighborhood(doc, 'app.open_tasks', { ...base, depth: 1, includeViews: true }));
    expect(v).toContain('app.tasks'); expect(v).toContain('app.projects');
  });
  it('ignores view dependencies by default', async () => {
    const doc = await docP;
    expect(neighborhood(doc, 'app.tasks', { ...base, depth: 1 }).tables).not.toContain('app.open_tasks');
    expect(neighborhood(doc, 'app.open_tasks', { ...base, depth: 1 }).tables).toEqual(['app.open_tasks']);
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
  it('with preferNonAudit lists the routes with the fewest audit relationships first, in id order among equals', async () => {
    const doc = await docP;
    const byId = shortestPaths(doc, 'app.tasks', 'app.teams', { includeAudit: true, max: 5 }).map((p) => p.map((r) => r.id));
    expect(byId).toEqual([
      ['app.tasks.tasks_assignee_fk', 'app.teams.teams_created_by_fk'],
      ['app.tasks.tasks_assignee_fk', 'app.teams.teams_owner_fk'],
      ['app.tasks.tasks_project_fk', 'app.projects.projects_team_fk'],
    ]);
    const preferred = shortestPaths(doc, 'app.tasks', 'app.teams', { includeAudit: true, max: 5, preferNonAudit: true }).map((p) => p.map((r) => r.id));
    expect(preferred).toEqual([byId[2], byId[0], byId[1]]);
    // The cut applies to the ordered list, so the audit-free route survives a max of one.
    expect(shortestPaths(doc, 'app.tasks', 'app.teams', { includeAudit: true, max: 1, preferNonAudit: true }).map((p) => p.map((r) => r.id))).toEqual([byId[2]]);
    // The preference weighs the whole route, not only its first hop: profiles reaches teams only through users and
    // then an audit key, so both routes cost one and keep their id order.
    expect(shortestPaths(doc, 'app.profiles', 'app.teams', { includeAudit: true, max: 5, preferNonAudit: true }).map((p) => p[1]!.id)).toEqual(['app.teams.teams_created_by_fk', 'app.teams.teams_owner_fk']);
  });
  it('with preferNonAudit finishes every cheaper route before a dearer one, whatever subtree it sits in', () => {
    // src reaches dst through y (one plain key, two audit keys) and through w (one plain key); by id the whole y
    // subtree, audit routes included, comes before w.
    const doc = buildDocumentFromCatalog(makeCatalog({
      tables: {
        'app.src': { columns: ['id', 'y_id', 'w_id'], pk: ['id'] },
        'app.y': { columns: ['id', 'dst_id', 'created_by', 'owner_id'], pk: ['id'] },
        'app.w': { columns: ['id', 'dst_id'], pk: ['id'] },
        'app.dst': { columns: ['id'], pk: ['id'] },
      },
      fks: [
        ['app.src.y_id', 'app.y.id', 'a_y'], ['app.src.w_id', 'app.w.id', 'b_w'],
        ['app.y.dst_id', 'app.dst.id', 'y_dst'], ['app.y.created_by', 'app.dst.id', 'y_created_by'], ['app.y.owner_id', 'app.dst.id', 'y_owner'],
        ['app.w.dst_id', 'app.dst.id', 'w_dst'],
      ],
    }));
    const ids = (o: { max: number; preferNonAudit?: boolean }) => shortestPaths(doc, 'app.src', 'app.dst', { includeAudit: true, ...o }).map((p) => p.map((r) => r.id.split('.').at(-1)).join('+'));
    expect(ids({ max: 10 })).toEqual(['a_y+y_created_by', 'a_y+y_dst', 'a_y+y_owner', 'b_w+w_dst']);
    expect(ids({ max: 10, preferNonAudit: true })).toEqual(['a_y+y_dst', 'b_w+w_dst', 'a_y+y_created_by', 'a_y+y_owner']);
    expect(ids({ max: 2, preferNonAudit: true })).toEqual(['a_y+y_dst', 'b_w+w_dst']);
  });
});

describe('neighborhood partition folding', () => {
  const pagila = parseDocument(JSON.parse(readFileSync(new URL('../fixtures/pagila.json', import.meta.url), 'utf8')));
  const isPartition = (id: string) => /^public\.payment_p\d/.test(id);
  it('by default partitions fold into their root: address d2 shows public.payment and no payment_p* tables', () => {
    const n = neighborhood(pagila, 'public.address', { ...base, depth: 2 });
    expect(n.tables).toContain('public.payment');
    expect(n.tables.filter(isPartition)).toEqual([]);
    expect(n.relationships.some((r) => isPartition(r.from) || isPartition(r.to))).toBe(false);
  });
  it('relationships of partitions count as the root\'s, one per distinct column mapping', () => {
    const n = neighborhood(pagila, 'public.customer', { ...base, depth: 1 });
    const fromPayment = n.relationships.filter((r) => r.from === 'public.payment' && r.to === 'public.customer');
    expect(fromPayment.map((r) => `${r.fromColumns}->${r.to}`)).toEqual(['customer_id->public.customer']);
    expect(n.tables).toContain('public.payment');
    // a partition's relationship reaches the focus through the root
    expect(neighborhood(pagila, 'public.payment', { ...base, depth: 1 }).tables.sort()).toEqual(['public.customer', 'public.payment', 'public.rental', 'public.staff']);
  });
  it('a partition focus shows itself plus its root, and other partitions still fold', () => {
    const n = neighborhood(pagila, 'public.payment_p2022_03', { ...base, depth: 2 });
    expect(n.tables).toContain('public.payment_p2022_03'); expect(n.tables).toContain('public.payment');
    expect(n.tables.filter(isPartition)).toEqual(['public.payment_p2022_03']);
    expect(n.relationships.some((r) => r.from === 'public.payment_p2022_03' && r.to === 'public.customer')).toBe(true);
  });
  it('foldPartitions: false keeps partitions as separate tables', () => {
    const n = neighborhood(pagila, 'public.customer', { ...base, depth: 1, foldPartitions: false });
    expect(n.tables.filter(isPartition).length).toBeGreaterThan(0);
  });
});
