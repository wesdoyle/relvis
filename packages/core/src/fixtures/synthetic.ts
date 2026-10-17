import type { Catalog, Column, Constraint, Table } from '../model/types.ts';
import { compareStrings } from '../util/compare.ts';

export function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const SCHEMAS = ['core', 'billing', 'catalog', 'ops', 'crm', 'analytics'];
const DOMAINS = ['order', 'invoice', 'shipment', 'product', 'customer', 'ticket', 'campaign', 'report', 'device', 'contract', 'payment', 'warehouse'];
const EXTRA = ['name text', 'status text', 'amount numeric(12,2)', 'notes text', 'started_at timestamp with time zone', 'ended_at timestamp with time zone', 'is_active boolean', 'priority integer', 'external_ref text', 'metadata jsonb'];
const TYPES = ['integer', 'text', 'numeric(12,2)', 'boolean', 'timestamp with time zone', 'uuid', 'jsonb'];

export function syntheticCatalog(opts: { tables: number; schemas: number; seed: number }): Catalog {
  const rand = rng(opts.seed);
  const pick = <T,>(arr: T[]) => arr[Math.floor(rand() * arr.length)]!;
  const schemas = SCHEMAS.slice(0, opts.schemas);
  const tables: Table[] = []; const columns: Column[] = []; const constraints: Constraint[] = [];
  const hubs = ['core.users', 'core.tenants', 'core.files', 'ops.audit_log'];
  const addTable = (id: string, cols: Array<[string, string, boolean]>, pk: string[]) => {
    const [schema, name] = id.split('.') as [string, string];
    tables.push({ id, schema, name, kind: 'table', comment: rand() < 0.3 ? `Synthetic ${name}` : null, rowEstimate: Math.floor(10 ** (rand() * 6)), sizeBytes: null, partitionOf: null, partitionBound: null, inherits: [] });
    cols.forEach(([n, t, nullable], i) => columns.push({ table: id, ordinal: i + 1, name: n, type: t, nullable, default: null, identity: null, generated: null, comment: null, sequence: null }));
    constraints.push({ id: `${id}.${name}_pkey`, table: id, kind: 'primary', name: `${name}_pkey`, columns: pk, references: null, definition: null });
  };
  const addFk = (from: string, col: string, to: string, nullable: boolean) => {
    const name = `${from.split('.')[1]}_${col}_fkey`;
    constraints.push({ id: `${from}.${name}`, table: from, kind: 'foreign', name, columns: [col], references: { table: to, columns: ['id'], onDelete: nullable ? 'set null' : 'cascade', onUpdate: 'no action', match: 'simple', deferrable: false, initiallyDeferred: false }, definition: null });
  };
  for (const h of hubs) addTable(h, [['id', 'integer', false], ['name', 'text', false], ['created_at', 'timestamp with time zone', false]], ['id']);
  const ids: string[] = [...hubs];
  const perSchema = Math.ceil((opts.tables - hubs.length) / schemas.length);
  for (const schema of schemas) {
    const domainTables: string[] = [];
    for (let i = 0; i < perSchema && ids.length < opts.tables; i++) {
      const chain = Math.floor(i / 6);
      const domain = DOMAINS[chain % DOMAINS.length]!;
      const name = i % 6 === 0 ? (chain < DOMAINS.length ? domain : `${domain}_${i}`) : `${domain}_${['item', 'line', 'note', 'event', 'attachment'][i % 5]}_${i}`;
      const id = `${schema}.${name}`;
      const cols: Array<[string, string, boolean]> = [['id', 'integer', false]];
      const fkCols: Array<[string, string, boolean]> = [];
      if (i % 6 !== 0 && domainTables.length) { const parent = domainTables[domainTables.length - 1]!; fkCols.push([`${parent.split('.')[1]}_id`, parent, false]); }
      if (rand() < 0.5 && domainTables.length > 1) { const other = pick(domainTables); fkCols.push([`${other.split('.')[1]}_ref_id`, other, true]); }
      if (rand() < 0.7) fkCols.push(['tenant_id', 'core.tenants', false]);
      if (rand() < 0.4) fkCols.push(['created_by', 'core.users', true]);
      if (rand() < 0.2) fkCols.push(['file_id', 'core.files', true]);
      for (const [c] of fkCols) cols.push([c, 'integer', fkCols.find((f) => f[0] === c)![2]]);
      const extras = 4 + Math.floor(rand() * 8);
      for (let e = 0; e < extras; e++) { const [n, t] = (EXTRA[(e + i) % EXTRA.length] ?? 'x text').split(' ') as [string, string]; cols.push([`${n}${e >= EXTRA.length ? e : ''}`, t ?? pick(TYPES), rand() < 0.5]); }
      addTable(id, cols, ['id']);
      for (const [c, to, nullable] of fkCols) addFk(id, c, to, nullable);
      ids.push(id); if (i % 6 === 0) domainTables.length = 0; domainTables.push(id);
      // junction every ~10th table
      if (i % 10 === 9 && domainTables.length >= 2) {
        const a = domainTables[0]!; const b = domainTables[1]!;
        const jid = `${schema}.${a.split('.')[1]}_${b.split('.')[1]}`;
        if (!tables.some((t) => t.id === jid) && ids.length < opts.tables) {
          addTable(jid, [[`${a.split('.')[1]}_id`, 'integer', false], [`${b.split('.')[1]}_id`, 'integer', false], ['linked_at', 'timestamp with time zone', false]], [`${a.split('.')[1]}_id`, `${b.split('.')[1]}_id`]);
          addFk(jid, `${a.split('.')[1]}_id`, a, false); addFk(jid, `${b.split('.')[1]}_id`, b, false); ids.push(jid);
        }
      }
    }
  }
  return {
    database: { name: 'synthetic', serverVersion: null, extractedAt: '2026-01-01T00:00:00Z', source: 'dump' },
    schemas: schemas.map((name) => ({ name, owner: null, comment: null })),
    tables: tables.sort((a, b) => compareStrings(a.id, b.id)), columns, constraints: constraints.sort((a, b) => compareStrings(a.id, b.id)),
    indexes: [], types: [], sequences: [], viewDependencies: [], extraction: { warnings: [] },
  };
}
