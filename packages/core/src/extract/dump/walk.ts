import type { Catalog, Column, Constraint, Index, Sequence, Table, TypeDef, Warning } from '../../model/types.ts';
import { schemaAllowed, type ExtractOptions } from '../options.ts';
import { mapFkAction, mapMatch } from '../live/map.ts';
import { formatTypeName, type TypeName } from './typename.ts';
import { exprText, predicateText, qualify, svals, type RangeVar } from './expr.ts';
import { sliceClause } from './source.ts';
import { compareStrings } from '../../util/compare.ts';

// The parser output is untyped JSON; the walker indexes it dynamically.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = Record<string, any>;

export interface Walker {
  tables: Map<string, Table>; columns: Column[]; constraints: Constraint[]; indexes: Index[]; types: Map<string, TypeDef>;
  sequences: Map<string, Sequence>; viewDeps: Array<{ view: string; references: string }>; schemas: Map<string, { name: string; owner: string | null; comment: string | null }>;
  warnings: Warning[]; options: ExtractOptions; source: Buffer;
  /** column names referenced by each check constraint's expression, resolved against the table's columns in finish() */
  checkRefs: Map<string, string[]>;
}

export function newWalker(options: ExtractOptions, source: string): Walker {
  return { tables: new Map(), columns: [], constraints: [], indexes: [], types: new Map(), sequences: new Map(), viewDeps: [], schemas: new Map(), warnings: [], options, source: Buffer.from(source, 'utf8'), checkRefs: new Map() };
}

function allowed(w: Walker, r: RangeVar): boolean { return schemaAllowed(r.schemaname ?? 'public', w.options); }
function noteSchema(w: Walker, name: string) { if (!w.schemas.has(name)) w.schemas.set(name, { name, owner: null, comment: null }); }

function addTable(w: Walker, r: RangeVar, kind: Table['kind']) {
  const id = qualify(r); noteSchema(w, r.schemaname ?? 'public');
  w.tables.set(id, { id, schema: r.schemaname ?? 'public', name: r.relname, kind, comment: null, rowEstimate: null, sizeBytes: null, partitionOf: null, partitionBound: null, inherits: [] });
}

function addColumns(w: Walker, table: string, elts: Node[] | undefined) {
  let ordinal = (w.columns.filter((c) => c.table === table).length) + 1;
  for (const e of elts ?? []) {
    const def = e.ColumnDef; if (!def) continue;
    const col: Column = { table, ordinal: ordinal++, name: def.colname, type: formatTypeName(def.typeName as TypeName, w.source), nullable: true, default: null, identity: null, generated: null, comment: null, sequence: null };
    for (const c of def.constraints ?? []) {
      const k = c.Constraint;
      switch (k.contype) {
        case 'CONSTR_NOTNULL': col.nullable = false; break;
        case 'CONSTR_DEFAULT': col.default = exprText(k.raw_expr); break;
        case 'CONSTR_IDENTITY': col.identity = k.generated_when === 'a' ? 'always' : 'by default'; col.nullable = false; break;
        case 'CONSTR_GENERATED': col.generated = exprText(k.raw_expr); break;
        case 'CONSTR_PRIMARY': col.nullable = false; addTableConstraint(w, table, { ...k, keys: [{ String: { sval: def.colname } }] }); break;
        case 'CONSTR_UNIQUE': addTableConstraint(w, table, { ...k, keys: [{ String: { sval: def.colname } }] }); break;
        case 'CONSTR_FOREIGN': addTableConstraint(w, table, { ...k, fk_attrs: [{ String: { sval: def.colname } }] }); break;
        case 'CONSTR_CHECK': addTableConstraint(w, table, k); break;
        default: w.warnings.push({ code: 'dump_skipped_column_constraint', message: `skipped ${k.contype} on ${table}.${def.colname}` });
      }
    }
    const existing = w.columns.findIndex((x) => x.table === table && x.name === col.name);
    if (existing >= 0) { col.ordinal = w.columns[existing]!.ordinal; ordinal--; w.columns[existing] = col; } else w.columns.push(col);
  }
}

/** Name PostgreSQL gives an unnamed constraint (ChooseConstraintName without collision handling). */
function defaultConstraintName(tname: string, k: Node): string {
  switch (k.contype) {
    case 'CONSTR_PRIMARY': return `${tname}_pkey`;
    case 'CONSTR_UNIQUE': return `${[tname, ...svals(k.keys)].join('_')}_key`;
    case 'CONSTR_FOREIGN': return `${[tname, ...svals(k.fk_attrs)].join('_')}_fkey`;
    case 'CONSTR_CHECK': return `${tname}_check`;
    default: return `${tname}_${k.contype.replace('CONSTR_', '').toLowerCase()}`;
  }
}

function addTableConstraint(w: Walker, table: string, k: Node) {
  const tname = table.slice(table.indexOf('.') + 1);
  const name: string = k.conname ?? defaultConstraintName(tname, k);
  const base = { id: `${table}.${name}`, table, name, references: null as Constraint['references'], definition: null as string | null };
  switch (k.contype) {
    case 'CONSTR_PRIMARY': case 'CONSTR_UNIQUE': {
      const primary = k.contype === 'CONSTR_PRIMARY';
      const columns = svals(k.keys);
      w.constraints.push({ ...base, kind: primary ? 'primary' : 'unique', columns });
      // PostgreSQL creates a backing index that pg_dump does not emit as CREATE INDEX; the live extractor lists it.
      w.indexes.push({ id: `${table}.${name}`, table, name, definition: `CREATE UNIQUE INDEX ${name} ON ${table} USING btree (${columns.join(', ')})`, columns, expressions: false, unique: true, primary, predicate: null, method: 'btree' });
      break;
    }
    case 'CONSTR_CHECK':
      w.constraints.push({ ...base, kind: 'check', columns: [], definition: `CHECK ${predicateText(k.raw_expr)}` });
      w.checkRefs.set(base.id, columnRefs(k.raw_expr));
      break;
    case 'CONSTR_EXCLUSION': {
      // Each exclusion element is [IndexElem, operator]; expression elements carry no column name (as conkey has 0).
      const elems: Node[] = (k.exclusions ?? []).map((x: Node) => x.List.items[0].IndexElem);
      const columns = elems.map((e) => e?.name).filter((x: unknown): x is string => typeof x === 'string');
      w.constraints.push({ ...base, kind: 'exclusion', columns, definition: exclusionText(w.source, k.location) });
      // Backing index, as for primary/unique: pg_dump does not emit it, the live extractor lists it.
      const method: string = k.access_method ?? 'btree';
      const keys = elems.map((e) => e?.name ?? `(${exprText(e?.expr)})`).join(', ');
      const predicate = k.where_clause ? predicateText(k.where_clause) : null;
      w.indexes.push({ id: base.id, table, name, definition: `CREATE INDEX ${name} ON ${table} USING ${method} (${keys})${predicate ? ` WHERE ${predicate}` : ''}`, columns, expressions: elems.some((e) => !!e?.expr), unique: false, primary: false, predicate, method });
      break;
    }
    case 'CONSTR_FOREIGN': {
      const refTable = qualify(k.pktable as RangeVar);
      w.constraints.push({ ...base, kind: 'foreign', columns: svals(k.fk_attrs), references: { table: refTable, columns: svals(k.pk_attrs), onDelete: mapFkAction(k.fk_del_action ?? 'a'), onUpdate: mapFkAction(k.fk_upd_action ?? 'a'), match: mapMatch(k.fk_matchtype ?? 's'), deferrable: !!k.deferrable, initiallyDeferred: !!k.initdeferred } });
      break;
    }
    default: w.warnings.push({ code: 'dump_skipped_constraint', message: `skipped ${k.contype} on ${table}`, object: table });
  }
}

/** Distinct column names referenced by ColumnRef nodes in an expression, in tree order. */
function columnRefs(expr: unknown): string[] {
  const out = new Set<string>();
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    for (const [k, v] of Object.entries(node as Node)) {
      if (k === 'ColumnRef') { const name = (v as Node).fields?.at(-1)?.String?.sval; if (typeof name === 'string') out.add(name); }
      else visit(v);
    }
  };
  visit(expr);
  return [...out];
}

/** `EXCLUDE USING ...` sliced from the source, starting at the EXCLUDE keyword at or after the constraint's location. */
function exclusionText(source: Buffer, location: number): string {
  const head = source.subarray(location, location + 512).toString('latin1');
  const at = /\bEXCLUDE\b/i.exec(head);
  return sliceClause(source, location + (at?.index ?? 0));
}

export function walkStatement(w: Walker, stmt: Node, stmtText: string): void {
  const key = Object.keys(stmt)[0]!; const n = stmt[key];
  switch (key) {
    case 'CreateSchemaStmt': if (schemaAllowed(n.schemaname, w.options)) noteSchema(w, n.schemaname); return;
    case 'CreateStmt': {
      const r = n.relation as RangeVar; if (!allowed(w, r)) return;
      const partitioned = !!n.partspec; const isPartition = !!n.partbound;
      addTable(w, r, partitioned ? 'partitioned' : isPartition ? 'partition' : 'table');
      const id = qualify(r); const t = w.tables.get(id)!;
      if (isPartition && n.inhRelations?.[0]) { t.partitionOf = qualify(n.inhRelations[0].RangeVar); t.partitionBound = boundText(stmtText); }
      else if (n.inhRelations) t.inherits = n.inhRelations.map((x: Node) => qualify(x.RangeVar));
      // Child tables (INHERITS and PARTITION OF) carry their parents' columns first, as in pg_attribute.
      const parents: string[] = (n.inhRelations ?? []).map((x: Node) => qualify(x.RangeVar));
      for (const parent of parents) {
        for (const pc of w.columns.filter((x) => x.table === parent)) {
          if (!w.columns.some((x) => x.table === id && x.name === pc.name)) w.columns.push({ ...pc, table: id, ordinal: w.columns.filter((x) => x.table === id).length + 1, comment: null });
        }
      }
      addColumns(w, id, n.tableElts);
      for (const e of n.tableElts ?? []) if (e.Constraint) addTableConstraint(w, id, e.Constraint);
      return;
    }
    case 'AlterTableStmt': {
      const r = n.relation as RangeVar; if (!allowed(w, r)) return;
      const id = qualify(r);
      for (const c of n.cmds ?? []) {
        const cmd = c.AlterTableCmd;
        switch (cmd.subtype) {
          case 'AT_AddConstraint': addTableConstraint(w, id, cmd.def.Constraint); break;
          case 'AT_ColumnDefault': { const col = w.columns.find((x) => x.table === id && x.name === cmd.name); if (col) col.default = cmd.def ? exprText(cmd.def) : null; break; }
          case 'AT_SetNotNull': { const col = w.columns.find((x) => x.table === id && x.name === cmd.name); if (col) col.nullable = false; break; }
          case 'AT_AttachPartition': { const child = w.tables.get(qualify(cmd.def.PartitionCmd.name)); if (child) { child.kind = 'partition'; child.partitionOf = id; child.partitionBound = boundText(stmtText); } break; }
          case 'AT_AddInherit': { const t = w.tables.get(id); if (t) t.inherits.push(qualify(cmd.def.RangeVar)); break; }
          case 'AT_AddIdentity': { const col = w.columns.find((x) => x.table === id && x.name === cmd.name); if (col) { col.identity = cmd.def?.Constraint?.generated_when === 'a' ? 'always' : 'by default'; col.nullable = false; } break; }
          case 'AT_ChangeOwner': case 'AT_SetStatistics': case 'AT_SetStorage': case 'AT_ClusterOn': case 'AT_EnableRowSecurity': case 'AT_SetRelOptions': case 'AT_ReplicaIdentity': break;
          default: w.warnings.push({ code: 'dump_skipped_alter', message: `skipped ${cmd.subtype} on ${id}`, object: id });
        }
      }
      return;
    }
    case 'IndexStmt': {
      const r = n.relation as RangeVar; if (!allowed(w, r)) return;
      const table = qualify(r);
      // indexParams are the key elements; INCLUDE columns arrive separately in indexIncludingParams and are not keys.
      const keys: Node[] = (n.indexParams ?? []).map((p: Node) => p.IndexElem);
      const columns = keys.map((e) => e.name).filter((x: unknown): x is string => typeof x === 'string');
      const expressions = keys.some((e) => !!e.expr);
      w.indexes.push({ id: `${table}.${n.idxname}`, table, name: n.idxname, definition: stmtText.trim().replace(/;$/, ''), columns, expressions, unique: !!n.unique, primary: !!n.primary, predicate: n.whereClause ? predicateText(n.whereClause) : null, method: n.accessMethod ?? 'btree' });
      return;
    }
    case 'CommentStmt': {
      const parts = n.object?.List ? svals(n.object.List.items) : n.object?.String ? [n.object.String.sval] : [];
      switch (n.objtype) {
        case 'OBJECT_TABLE': case 'OBJECT_VIEW': case 'OBJECT_MATVIEW': case 'OBJECT_FOREIGN_TABLE': { const t = w.tables.get(parts.join('.')); if (t) t.comment = n.comment ?? null; return; }
        case 'OBJECT_COLUMN': { const table = parts.slice(0, -1).join('.'); const col = w.columns.find((x) => x.table === table && x.name === parts.at(-1)); if (col) col.comment = n.comment ?? null; return; }
        case 'OBJECT_SCHEMA': { const s = w.schemas.get(parts[0]!); if (s) s.comment = n.comment ?? null; return; }
        case 'OBJECT_TYPE': case 'OBJECT_DOMAIN': { const id = n.object?.TypeName ? svals(n.object.TypeName.names).join('.') : parts.join('.'); const t = w.types.get(id); if (t) t.comment = n.comment ?? null; return; }
        default: return;
      }
    }
    case 'CreateEnumStmt': { const parts = svals(n.typeName); const schema = parts.length > 1 ? parts[0]! : 'public'; if (!schemaAllowed(schema, w.options)) return; const name = parts.at(-1)!; const id = `${schema}.${name}`; noteSchema(w, schema); w.types.set(id, { id, schema, name, kind: 'enum', comment: null, labels: svals(n.vals), baseType: null, constraints: null, fields: null }); return; }
    case 'CreateDomainStmt': { const parts = svals(n.domainname); const schema = parts.length > 1 ? parts[0]! : 'public'; if (!schemaAllowed(schema, w.options)) return; const name = parts.at(-1)!; const id = `${schema}.${name}`; noteSchema(w, schema);
      const constraints = (n.constraints ?? []).filter((c: Node) => c.Constraint.contype === 'CONSTR_CHECK').map((c: Node) => `CHECK ${predicateText(c.Constraint.raw_expr)}`);
      w.types.set(id, { id, schema, name, kind: 'domain', comment: null, labels: null, baseType: formatTypeName(n.typeName, w.source), constraints, fields: null }); return; }
    case 'CompositeTypeStmt': { const r = n.typevar as RangeVar; if (!allowed(w, r)) return; const id = qualify(r); noteSchema(w, r.schemaname ?? 'public');
      w.types.set(id, { id, schema: r.schemaname ?? 'public', name: r.relname, kind: 'composite', comment: null, labels: null, baseType: null, constraints: null, fields: (n.coldeflist ?? []).map((c: Node) => ({ name: c.ColumnDef.colname, type: formatTypeName(c.ColumnDef.typeName, w.source) })) }); return; }
    case 'ViewStmt': { const r = n.view as RangeVar; if (!allowed(w, r)) return; addTable(w, r, 'view'); const id = qualify(r); dropViewContents(w, id); collectViewDeps(w, id, n.query); addViewColumns(w, id, n.query, n.aliases); return; }
    case 'CreateTableAsStmt': { if (n.objtype !== 'OBJECT_MATVIEW') return; const r = n.into.rel as RangeVar; if (!allowed(w, r)) return; addTable(w, r, 'materialized_view'); const id = qualify(r); collectViewDeps(w, id, n.query); addViewColumns(w, id, n.query, n.into.colNames); return; }
    case 'CreateSeqStmt': { const r = n.sequence as RangeVar; if (!allowed(w, r)) return; const id = qualify(r); noteSchema(w, r.schemaname ?? 'public'); w.sequences.set(id, { id, schema: r.schemaname ?? 'public', name: r.relname, ownedBy: null }); return; }
    case 'AlterSeqStmt': { const r = n.sequence as RangeVar; const seq = w.sequences.get(qualify(r)); if (!seq) return;
      for (const o of n.options ?? []) if (o.DefElem.defname === 'owned_by') { const parts = svals(o.DefElem.arg.List.items); if (parts.length >= 2) { const column = parts.at(-1)!; const table = parts.length === 3 ? `${parts[0]}.${parts[1]}` : `public.${parts[0]}`; seq.ownedBy = { table, column }; const col = w.columns.find((x) => x.table === table && x.name === column); if (col) col.sequence = seq.id; } }
      return; }
    case 'CreateForeignTableStmt': { const r = n.base.relation as RangeVar; if (!allowed(w, r)) return; addTable(w, r, 'foreign'); addColumns(w, qualify(r), n.base.tableElts); return; }
    case 'VariableSetStmt': case 'SelectStmt': case 'CreateExtensionStmt': case 'AlterOwnerStmt': case 'GrantStmt': case 'CreateFunctionStmt': case 'CreateTrigStmt': case 'DoStmt': case 'CreatePolicyStmt': case 'DefineStmt': case 'CreateCastStmt': case 'AlterTableMoveAllStmt':
      return;
    default: w.warnings.push({ code: 'dump_skipped_statement', message: `skipped ${key}` });
  }
}

/** CREATE OR REPLACE VIEW (pg_dump's stub-then-replace for circular dependencies) supersedes earlier columns and dependencies. */
function dropViewContents(w: Walker, view: string) {
  w.columns = w.columns.filter((c) => c.table !== view);
  w.viewDeps = w.viewDeps.filter((d) => d.view !== view);
}

/** "FOR VALUES ..." text sliced from the statement source; the parser does not deparse partition bounds. */
function boundText(stmtText: string): string | null {
  const m = /\b(FOR VALUES\b|DEFAULT\s*;?\s*$)/i.exec(stmtText);
  if (!m) return null;
  // Read to the statement-ending semicolon, skipping semicolons inside quoted literals.
  let inQuote = false; let end = stmtText.length;
  for (let i = m.index; i < stmtText.length; i++) {
    const ch = stmtText[i];
    if (ch === "'") inQuote = !inQuote;
    else if (ch === ';' && !inQuote) { end = i; break; }
  }
  return stmtText.slice(m.index, end).trim();
}

/** Relation names referenced anywhere in a view query (FROM, JOIN, subqueries, CTE bodies). */
function collectViewDeps(w: Walker, view: string, query: Node) {
  const vars: RangeVar[] = []; const ctes = new Set<string>();
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    for (const [k, v] of Object.entries(node as Node)) {
      if (k === 'RangeVar') vars.push(v as RangeVar);
      else { if (k === 'CommonTableExpr') ctes.add((v as Node).ctename); visit(v); }
    }
  };
  visit(query);
  // Unqualified names declared in a WITH clause are CTE references, not tables.
  const found = new Set(vars.filter((r) => r.schemaname || !ctes.has(r.relname)).map(qualify));
  for (const ref of [...found].sort(compareStrings)) if (ref !== view) w.viewDeps.push({ view, references: ref });
}

/** View columns from aliases or the target list (first branch of a set operation); types are unknown in a dump, recorded as 'unknown'. */
function addViewColumns(w: Walker, view: string, query: Node, aliases?: Node[]) {
  let names: Array<string | undefined>;
  if (aliases?.length) names = svals(aliases as Array<{ String: { sval: string } }>);
  else {
    let sel: Node | undefined = query.SelectStmt;
    while (sel && sel.op && sel.op !== 'SETOP_NONE') sel = sel.larg?.SelectStmt ?? sel.larg;
    const targets: Node[] = sel?.targetList ?? [];
    names = targets.map((t) => t.ResTarget.name ?? t.ResTarget.val?.ColumnRef?.fields?.at(-1)?.String?.sval);
    if (!targets.length) { w.warnings.push({ code: 'dump_view_columns_unknown', message: `${view}: columns could not be derived from the query`, object: view }); return; }
  }
  let ordinal = 1;
  for (const name of names) {
    if (!name) { w.warnings.push({ code: 'dump_view_column_unnamed', message: `${view}: column ${ordinal} has no resolvable name`, object: view }); ordinal++; continue; }
    w.columns.push({ table: view, ordinal: ordinal++, name, type: 'unknown', nullable: true, default: null, identity: null, generated: null, comment: null, sequence: null });
  }
}

export function finish(w: Walker, databaseName: string): Catalog {
  const tableIds = new Set(w.tables.keys());
  // Parity with the live extractor: list only schemas that own an extracted table, type or sequence.
  const used = new Set([...w.tables.values(), ...w.types.values(), ...w.sequences.values()].map((x) => x.schema));
  for (const k of w.constraints) if (k.references && !tableIds.has(k.references.table)) w.warnings.push({ code: 'fk_target_excluded', message: `${k.id} references ${k.references.table}, which is outside the extracted schemas`, object: k.id });
  // dedupe view deps for tables that are referenced but excluded by schema filters (keep them: explorer tolerates dangling refs)
  // Check-constraint columns: referenced names that are columns of the table, in column order (the live side orders conkey the same way).
  for (const k of w.constraints) {
    const refs = w.checkRefs.get(k.id); if (!refs) continue;
    k.columns = w.columns.filter((c) => c.table === k.table && refs.includes(c.name)).sort((a, b) => a.ordinal - b.ordinal).map((c) => c.name);
  }
  const warnings = [...w.warnings, { code: 'dump_no_stats', message: 'Row estimates and sizes are unavailable when extracting from a dump' }];
  const byId = (a: { id: string }, b: { id: string }) => compareStrings(a.id, b.id);
  return {
    database: { name: databaseName, serverVersion: null, extractedAt: new Date().toISOString(), source: 'dump' },
    schemas: [...w.schemas.values()].filter((s) => used.has(s.name)).sort((a, b) => compareStrings(a.name, b.name)),
    tables: [...w.tables.values()].sort(byId),
    columns: w.columns.filter((c) => tableIds.has(c.table)).sort((a, b) => compareStrings(a.table, b.table) || a.ordinal - b.ordinal),
    constraints: w.constraints.filter((k) => tableIds.has(k.table)).sort(byId),
    indexes: w.indexes.filter((i) => tableIds.has(i.table)).sort(byId),
    types: [...w.types.values()].sort(byId),
    sequences: [...w.sequences.values()].sort(byId),
    viewDependencies: w.viewDeps.filter((v) => tableIds.has(v.view)).sort((a, b) => compareStrings(a.view, b.view) || compareStrings(a.references, b.references)),
    extraction: { warnings },
  };
}
