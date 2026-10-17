import { describe, it, expect } from 'vitest';
import { makeCatalog } from './helpers/catalog.ts';
import { deriveRelationships } from '../src/analyze/relationships.ts';
import { findJunctions } from '../src/analyze/junctions.ts';
import { findHubs } from '../src/analyze/hubs.ts';
import { resolveAnalyzeOptions } from '../src/analyze/options.ts';

const opts = resolveAnalyzeOptions({});

describe('deriveRelationships', () => {
  it('many-to-one, optional when FK column nullable', () => {
    const c = makeCatalog({ tables: { 'p.a': { columns: ['id'], pk: ['id'] }, 'p.b': { columns: ['id', 'a_id?'], pk: ['id'] } }, fks: [['p.b.a_id', 'p.a.id', 'b_a_fk']] });
    const [r] = deriveRelationships(c, opts);
    expect(r).toEqual({ id: 'p.b.b_a_fk', from: 'p.b', fromColumns: ['a_id'], to: 'p.a', toColumns: ['id'], fromCardinality: 'many', fromOptional: true, audit: false });
  });
  it('one-to-one when a unique constraint covers exactly the FK columns', () => {
    const c = makeCatalog({ tables: { 'p.a': { columns: ['id'], pk: ['id'] }, 'p.b': { columns: ['id', 'a_id'], pk: ['id'], unique: [['a_id']] } }, fks: [['p.b.a_id', 'p.a.id']] });
    expect(deriveRelationships(c, opts)[0]).toMatchObject({ fromCardinality: 'one', fromOptional: false });
  });
  it('one-to-one when the FK columns are the primary key', () => {
    const c = makeCatalog({ tables: { 'p.a': { columns: ['id'], pk: ['id'] }, 'p.b': { columns: ['a_id'], pk: ['a_id'] } }, fks: [['p.b.a_id', 'p.a.id']] });
    expect(deriveRelationships(c, opts)[0]?.fromCardinality).toBe('one');
  });
  it('a unique constraint on a superset of the FK columns does not make it one-to-one', () => {
    const c = makeCatalog({ tables: { 'p.a': { columns: ['id'], pk: ['id'] }, 'p.b': { columns: ['id', 'a_id', 'x'], pk: ['id'], unique: [['a_id', 'x']] } }, fks: [['p.b.a_id', 'p.a.id']] });
    expect(deriveRelationships(c, opts)[0]?.fromCardinality).toBe('many');
  });
  it('flags audit columns by default pattern', () => {
    const c = makeCatalog({ tables: { 'p.users': { columns: ['id'], pk: ['id'] }, 'p.t': { columns: ['id', 'created_by?', 'owner_id', 'approver?'], pk: ['id'] } },
      fks: [['p.t.created_by', 'p.users.id'], ['p.t.owner_id', 'p.users.id'], ['p.t.approver', 'p.users.id']] });
    expect(deriveRelationships(c, opts).map((r) => r.audit)).toEqual([true, true, false]);
  });
  it('unique indexes with expression keys do not count as covering the FK columns', () => {
    const c = makeCatalog({ tables: { 'p.t': { columns: ['id'], pk: ['id'] }, 'p.items': { columns: ['id', 'tenant_id', 'name'], pk: ['id'] } }, fks: [['p.items.tenant_id', 'p.t.id']] });
    const idx = { table: 'p.items', definition: '', unique: true, primary: false, predicate: null, method: 'btree' };
    c.indexes.push({ ...idx, id: 'p.items.expr', name: 'expr', columns: ['tenant_id'], expressions: true });
    expect(deriveRelationships(c, opts)[0]?.fromCardinality).toBe('many');
    c.indexes.push({ ...idx, id: 'p.items.plain', name: 'plain', columns: ['tenant_id'], expressions: false });
    expect(deriveRelationships(c, opts)[0]?.fromCardinality).toBe('one');
  });
  it('composite FK keeps column order', () => {
    const c = makeCatalog({ tables: { 'p.a': { columns: ['x', 'y'], pk: ['x', 'y'] }, 'p.b': { columns: ['id', 'ax', 'ay'], pk: ['id'] } }, fks: [['p.b.ax+ay', 'p.a.x+y']] });
    expect(deriveRelationships(c, opts)[0]).toMatchObject({ fromColumns: ['ax', 'ay'], toColumns: ['x', 'y'] });
  });
});

describe('findJunctions', () => {
  const base = { 'p.a': { columns: ['id'], pk: ['id'] }, 'p.b': { columns: ['id'], pk: ['id'] } };
  it('detects a classic junction with a timestamp column', () => {
    const c = makeCatalog({ tables: { ...base, 'p.ab': { columns: ['a_id', 'b_id', 'joined_at'], pk: ['a_id', 'b_id'] } }, fks: [['p.ab.a_id', 'p.a.id', 'fa'], ['p.ab.b_id', 'p.b.id', 'fb']] });
    const rels = deriveRelationships(c, opts);
    expect(findJunctions(c, rels, opts)).toEqual([{ table: 'p.ab', left: 'p.a', right: 'p.b', leftConstraint: 'p.ab.fa', rightConstraint: 'p.ab.fb' }]);
  });
  it('rejects a table with three FKs even when the PK is two of them (Review Focus 3)', () => {
    const c = makeCatalog({ tables: { ...base, 'p.c': { columns: ['id'], pk: ['id'] }, 'p.ab': { columns: ['a_id', 'b_id', 'c_id'], pk: ['a_id', 'b_id'] } }, fks: [['p.ab.a_id', 'p.a.id'], ['p.ab.b_id', 'p.b.id'], ['p.ab.c_id', 'p.c.id']] });
    expect(findJunctions(c, deriveRelationships(c, opts), opts)).toEqual([]);
  });
  it('accepts extra audit FKs and audit columns alongside the two key FKs', () => {
    const c = makeCatalog({ tables: { 'p.users': { columns: ['id'], pk: ['id'] }, 'p.roles': { columns: ['id'], pk: ['id'] },
      'p.user_roles': { columns: ['user_id', 'role_id', 'created_by?', 'updated_by?', 'granted_at', 'note?'], pk: ['user_id', 'role_id'] } },
    fks: [['p.user_roles.user_id', 'p.users.id', 'fu'], ['p.user_roles.role_id', 'p.roles.id', 'fr'], ['p.user_roles.created_by', 'p.users.id', 'fc']] });
    expect(findJunctions(c, deriveRelationships(c, opts), opts)).toEqual([{ table: 'p.user_roles', left: 'p.users', right: 'p.roles', leftConstraint: 'p.user_roles.fu', rightConstraint: 'p.user_roles.fr' }]);
  });
  it('rejects when the PK is not exactly the FK columns', () => {
    const c = makeCatalog({ tables: { ...base, 'p.ab': { columns: ['id', 'a_id', 'b_id'], pk: ['id'] } }, fks: [['p.ab.a_id', 'p.a.id'], ['p.ab.b_id', 'p.b.id']] });
    expect(findJunctions(c, deriveRelationships(c, opts), opts)).toEqual([]);
  });
  it('rejects when more than two extra columns exist', () => {
    const c = makeCatalog({ tables: { ...base, 'p.ab': { columns: ['a_id', 'b_id', 'x', 'y', 'z'], pk: ['a_id', 'b_id'] } }, fks: [['p.ab.a_id', 'p.a.id'], ['p.ab.b_id', 'p.b.id']] });
    expect(findJunctions(c, deriveRelationships(c, opts), opts)).toEqual([]);
  });
});

describe('findHubs', () => {
  it('uses the fixed threshold on small schemas', () => {
    const tables: Record<string, { columns: string[]; pk: string[] }> = { 'p.hub': { columns: ['id'], pk: ['id'] } };
    const fks: Array<[string, string]> = [];
    for (let i = 0; i < 9; i++) { tables[`p.t${i}`] = { columns: ['id', 'hub_id'], pk: ['id'] }; fks.push([`p.t${i}.hub_id`, 'p.hub.id']); }
    const c = makeCatalog({ tables, fks });
    const rels = deriveRelationships(c, opts);
    expect(findHubs(rels, c.tables.map((t) => t.id), opts)).toEqual([{ table: 'p.hub', inbound: 9 }]);
  });
  it('top-2% rule adds the most referenced tables on large schemas', () => {
    const tables: Record<string, { columns: string[]; pk: string[] }> = {}; const fks: Array<[string, string]> = [];
    for (let i = 0; i < 200; i++) tables[`p.t${i}`] = { columns: ['id', 'r'], pk: ['id'] };
    // t0 gets 5 inbound, t1 gets 4, everyone else ≤1
    for (let i = 2; i < 7; i++) fks.push([`p.t${i}.r`, 'p.t0.id']);
    for (let i = 7; i < 11; i++) fks.push([`p.t${i}.r`, 'p.t1.id']);
    for (let i = 11; i < 200; i++) fks.push([`p.t${i}.r`, `p.t${i - 1}.id`]);
    const c = makeCatalog({ tables, fks });
    const hubs = findHubs(deriveRelationships(c, opts), c.tables.map((t) => t.id), opts);
    expect(hubs.map((h) => h.table)).toEqual(['p.t0', 'p.t1']);
  });
});
