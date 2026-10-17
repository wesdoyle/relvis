import { z } from 'zod';
import { StatsSchema, FindingSchema } from './stats.ts';

export * from './stats.ts';

export const TableKindSchema = z.enum(['table', 'partitioned', 'partition', 'view', 'materialized_view', 'foreign']);
export const FkActionSchema = z.enum(['no action', 'restrict', 'cascade', 'set null', 'set default']);
export const FkMatchSchema = z.enum(['simple', 'full', 'partial']);

export const DatabaseSchema = z.object({
  name: z.string(),
  serverVersion: z.string().nullable(),
  extractedAt: z.string(),
  source: z.enum(['live', 'dump']),
  fingerprint: z.string().optional(),
});

export const SchemaEntrySchema = z.object({ name: z.string(), owner: z.string().nullable(), comment: z.string().nullable() });

export const TableSchema = z.object({
  id: z.string(), schema: z.string(), name: z.string(), kind: TableKindSchema,
  comment: z.string().nullable(), rowEstimate: z.number().nullable(), sizeBytes: z.number().nullable(),
  partitionOf: z.string().nullable(), partitionBound: z.string().nullable(), inherits: z.array(z.string()),
});

export const ColumnSchema = z.object({
  table: z.string(), ordinal: z.number().int(), name: z.string(), type: z.string(), nullable: z.boolean(),
  default: z.string().nullable(), identity: z.enum(['always', 'by default']).nullable(),
  generated: z.string().nullable(), comment: z.string().nullable(), sequence: z.string().nullable(),
});

export const ReferenceSchema = z.object({
  table: z.string(), columns: z.array(z.string()),
  onDelete: FkActionSchema, onUpdate: FkActionSchema, match: FkMatchSchema,
  deferrable: z.boolean(), initiallyDeferred: z.boolean(),
});

export const ConstraintSchema = z.object({
  id: z.string(), table: z.string(), kind: z.enum(['primary', 'foreign', 'unique', 'check', 'exclusion']),
  name: z.string(), columns: z.array(z.string()), references: ReferenceSchema.nullable(), definition: z.string().nullable(),
});

export const IndexSchema = z.object({
  id: z.string(), table: z.string(), name: z.string(), definition: z.string(),
  // key columns only (never INCLUDE columns); expressions is true when any key element is an expression
  columns: z.array(z.string()), expressions: z.boolean().default(false), // default: documents written before the flag existed
  unique: z.boolean(), primary: z.boolean(), predicate: z.string().nullable(), method: z.string(),
});

export const TypeDefSchema = z.object({
  id: z.string(), schema: z.string(), name: z.string(), kind: z.enum(['enum', 'domain', 'composite']), comment: z.string().nullable(),
  labels: z.array(z.string()).nullable(), baseType: z.string().nullable(), constraints: z.array(z.string()).nullable(),
  fields: z.array(z.object({ name: z.string(), type: z.string() })).nullable(),
});

export const SequenceSchema = z.object({
  id: z.string(), schema: z.string(), name: z.string(),
  ownedBy: z.object({ table: z.string(), column: z.string() }).nullable(),
});

export const WarningSchema = z.object({ code: z.string(), message: z.string(), object: z.string().optional() });

export const CatalogSchema = z.object({
  database: DatabaseSchema,
  schemas: z.array(SchemaEntrySchema),
  tables: z.array(TableSchema),
  columns: z.array(ColumnSchema),
  constraints: z.array(ConstraintSchema),
  indexes: z.array(IndexSchema),
  types: z.array(TypeDefSchema),
  sequences: z.array(SequenceSchema),
  viewDependencies: z.array(z.object({ view: z.string(), references: z.string() })),
  extraction: z.object({ warnings: z.array(WarningSchema) }),
});

export const RelationshipSchema = z.object({
  id: z.string(), from: z.string(), fromColumns: z.array(z.string()), to: z.string(), toColumns: z.array(z.string()),
  fromCardinality: z.enum(['one', 'many']), fromOptional: z.boolean(), audit: z.boolean(),
});

export const ClusterSchema = z.object({ id: z.string(), schema: z.string(), name: z.string(), tables: z.array(z.string()) });

export const AnalysisSchema = z.object({
  relationships: z.array(RelationshipSchema),
  junctions: z.array(z.object({ table: z.string(), left: z.string(), right: z.string(), leftConstraint: z.string(), rightConstraint: z.string() })),
  hubs: z.array(z.object({ table: z.string(), inbound: z.number().int() })),
  clusters: z.array(ClusterSchema),
  clusterEdges: z.array(z.object({ from: z.string(), to: z.string(), count: z.number().int(), auditCount: z.number().int() })),
  importance: z.record(z.string(), z.number()),
  tableCluster: z.record(z.string(), z.string()),
  findings: z.array(FindingSchema).default([]),
  cleanupScore: z.record(z.string(), z.number()).default({}),
  // The thresholds the findings were computed with; absent in documents written before they were recorded.
  cleanupThresholds: z.object({ unusedDays: z.number(), minWindowDays: z.number(), largeIndexBytes: z.number() }).optional(),
});

export const SchemaDocumentSchema = z.object({ version: z.literal(1), catalog: CatalogSchema, analysis: AnalysisSchema, stats: StatsSchema.optional() })
  .superRefine((doc, ctx) => {
    const tables = new Set(doc.catalog.tables.map((t) => t.id));
    for (const c of doc.catalog.columns) if (!tables.has(c.table)) ctx.addIssue({ code: 'custom', message: `column ${c.name} refers to unknown table ${c.table}` });
    for (const c of doc.catalog.constraints) if (!tables.has(c.table)) ctx.addIssue({ code: 'custom', message: `constraint ${c.id} refers to unknown table ${c.table}` });
    for (const i of doc.catalog.indexes) if (!tables.has(i.table)) ctx.addIssue({ code: 'custom', message: `index ${i.id} refers to unknown table ${i.table}` });
    // FK targets outside the extracted set are allowed (schema filters); they surface as warnings, not errors.
  });
