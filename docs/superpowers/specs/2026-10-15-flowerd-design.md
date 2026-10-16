# flowerd design

Date: 2026-10-15
Status: approved in conversation, awaiting written review
Repo: `~/personal/flowerd`

## 1. Purpose

flowerd reads a PostgreSQL database and produces an interactive
Entity-Relationship Diagram (ERD) explorer. The explorer is a web page
optimized for one job: a human, usually an engineer new to the
database, understanding the schema. It must stay useful on real
schemas with hundreds of tables across several Postgres schemas, where
every existing ERD tool degrades into a hairball or an empty canvas.

Primary reader: an engineer onboarding onto a large existing schema.
They need to find a table, see what it connects to, trace how two
tables relate, and read whatever documentation exists. Secondary
readers (reviewers, analysts) are served by the same page but not
optimized for.

Success criteria:

- A newcomer opens the page cold and can answer "what is this table,
  what references it, how do I get from A to B" faster than with psql
  plus a desktop database client.
- The first screen of a 500-table database is legible and oriented,
  not a hairball.
- Any view can be shared as a URL and reopened to the same state.
- Standard crow's-foot notation, drawn correctly from constraints.
- Works both as a running app against a live database and as a static
  site built from an extracted JSON file.

## 2. Research summary

Two surveys were run on 2026-10-15 (open-source ERD tools; layout and
rendering technology). Findings that drive this design:

Unsolved or poorly solved in current open-source tools:

1. No usable overview of a 300+ table schema. Tools either draw
   everything (SchemaSpy, Graphviz-based generators, Liam ERD) or
   start from an empty canvas (Azimutt).
2. No automatic domain grouping. Groups are hand-drawn (dbdiagram,
   DbSchema) or absent.
3. Layout instability. Every regeneration reshuffles the diagram.
4. Edge noise. Audit columns (`created_by`, `updated_by`) and hub
   tables (`users`, `accounts`) dominate every diagram.
5. Junction tables drawn as full entities instead of a many-to-many
   edge.
6. No URL-addressable view state in any surveyed tool.
7. Documentation signal (comments, row counts, index coverage) is kept
   in side panels rather than on the canvas.
8. Postgres schemas treated as a flat namespace.

Table stakes set by the leaders (Azimutt, Liam ERD): fuzzy search over
names and comments, a command palette, hover highlighting of related
tables and columns, a detail pane, find-path between two tables, and
a static shareable build.

Technology conclusions:

- ELK (elkjs) layered layout is the only browser-usable engine that
  supports per-column ports with orthogonal edge routing. It runs in a
  Web Worker. It is not incremental; stability must come from seeding
  positions and from not re-laying-out on every toggle. No published
  numbers exist for 500-node graphs, so a spike measures it.
- Framework flow libraries (React Flow, Vue Flow) are proven only to
  about 100 tables. Hand-controlled SVG with level-of-detail and
  viewport culling is the safer path for hundreds of tables.
- Live extraction must use pg_catalog, not information_schema, which
  mishandles composite and cross-schema foreign keys.
- libpg-query (the real Postgres parser compiled to WebAssembly) is
  the faithful way to read a `pg_dump --schema-only` file.

Research pattern adopted: "search, show context, expand on demand"
(van Ham and Perer) and Shneiderman's "overview first, zoom and
filter, details on demand". flowerd's map-then-focus model is a
direct application of both.

## 3. Decisions

| Decision | Choice | Rejected |
|---|---|---|
| Audience | Onboarding engineer on a large schema | Schema-change reviewer; mixed non-technical; generic |
| Input | Live connection and `pg_dump --schema-only` file | Either alone |
| Output | Nuxt app with a live server route, plus a CLI that extracts JSON for a static `nuxt generate` build | Single-file HTML; folder of static files only |
| Curation | In-browser edits saved to localStorage only | Committed config file; none |
| Fixtures | Public fixtures committed; company dumps used locally and gitignored | Company dump committed |
| Exploration model | Map then focus | Whole diagram with filters; empty canvas |
| Rendering | Custom SVG in Vue components, ELK in a Web Worker | Vue Flow; Canvas/WebGL |

## 4. Project shape

A pnpm workspace with three packages:

- `packages/core`: the schema model types, the two extractors, the
  inference pass, graph utilities, and layout request builders. Pure
  TypeScript, no Nuxt or DOM dependency. Everything else depends on
  it.
- `packages/cli`: the `flowerd` command. Thin: argument parsing,
  calling core, writing files, invoking the explorer build.
- `apps/explorer`: the Nuxt application. Vue components, the Nitro
  server route for live mode, the ELK worker, and the static build
  configuration.

Data modes, selected by Nuxt runtime config:

- Live mode. `DATABASE_URL` is set. A Nitro route `GET /api/schema`
  runs the live extractor and inference, caches the result in memory
  with a configurable TTL, and returns the model document. A
  `POST /api/schema/refresh` clears the cache. The explorer fetches
  `/api/schema` on load.
- Static mode. `flowerd extract` writes `schema.json`. `flowerd build`
  copies it into the explorer's public assets and runs
  `nuxt generate`. The output under `dist/` is a static site: open
  from disk or host anywhere. The explorer fetches `./schema.json`
  relative to the page. No server, no database access at runtime.

All view state lives in query parameters on the root route `/`, so
one prerendered page serves every deep link in static mode and
browser history works in both modes.

## 5. Schema model

One JSON document, defined as TypeScript types in `packages/core` and
validated on load. It has two top-level blocks: `catalog`, a faithful
mirror of what Postgres reports, and `analysis`, everything flowerd
infers (section 7). Keeping them separate lets a reader trust the
catalog block and lets inference change without touching extraction.

`catalog` contains:

- `database`: name, server version string, extracted-at timestamp,
  extraction source (`live` or `dump`), and a fingerprint (SHA-256 of
  the canonical catalog structure, defined in section 9.4) used as the
  localStorage key.
- `schemas`: name, owner, comment.
- `tables`: id (`schema.name`), kind (`table`, `partitioned`,
  `partition`, `view`, `materialized_view`, `foreign`), comment,
  row estimate (`reltuples`, null in dump mode or when never
  analyzed), total size in bytes (null in dump mode), partition parent
  id and partition bound when applicable, inheritance parent ids.
- `columns`: table id, ordinal, name, formatted type, nullable,
  default expression, identity (`always`, `by default`, null),
  generated expression, comment, and the id of a sequence owned by
  the column if any.
- `constraints`: id, table id, kind (`primary`, `foreign`, `unique`,
  `check`, `exclusion`), name, local column names in order, and for
  foreign keys the referenced table id, referenced column names in
  order, `onDelete`, `onUpdate`, match type, deferrable and initially
  deferred flags. Check and exclusion carry the definition text.
- `indexes`: id, table id, name, definition text, key column names
  (INCLUDE columns are not keys and are not listed), an `expressions`
  flag set when any key element is an expression, unique, primary,
  partial predicate text, index method.
- `types`: enums with ordered labels, domains with base type and
  constraints, composites with fields. Each with schema and comment.
- `sequences`: id, schema, name, owning column reference.
- `viewDependencies`: pairs of view id and referenced table or view
  id, derived from pg_rewrite and pg_depend.
- `extraction.warnings`: list of `{code, message, object?}` for
  skipped or partially read objects.

Objects owned by extensions and everything in `pg_catalog`,
`information_schema` and `pg_toast` are excluded.

## 6. Extraction

### 6.1 Live extractor

Uses the `postgres` driver (porsager). Read-only: every query is a
SELECT against pg_catalog, inside one repeatable-read, read-only
transaction, and the session starts with
`default_transaction_read_only = on`. Supports Postgres 12 and later;
behaviour on older servers is unspecified.

Connection (`packages/core/src/extract/live/connection.ts`, Node only).
`extractLive(conn: string | ConnectionOptions, options)`; a string is
`{ url }`. Each field resolves as: explicit option, then the connection
string, then the libpq variables (`PGHOST`, `PGPORT`, `PGDATABASE`,
`PGUSER`, `PGPASSWORD`, `PGSSLMODE`, `PGSSLROOTCERT`,
`PGCONNECT_TIMEOUT`, `PGAPPNAME`), then `~/.pgpass` or `PGPASSFILE`
(password only, libpq matching; a file with group or world access is
skipped with a notice), then defaults (localhost, 5432, database = user,
connect timeout 10 s, statement timeout 60 s, application name
`flowerd`). Connection strings: `postgres://` / `postgresql://` URLs,
`jdbc:postgresql://` URLs (`ssl=true` means `require`) and libpq
keyword strings. The resolved password is non-enumerable and never
appears in messages, notices, documents or a child's command line.

TLS (`sslmode` to the driver's `ssl`): `disable` = off; `prefer` = TLS
if offered; `require` = TLS without verification; `verify-ca` = CA chain
only; `verify-full` = CA chain and host name. Default: `prefer` for
localhost, loopback addresses and Unix sockets; otherwise `verify-full`
when `sslrootcert` is given, else `require` with a notice recommending
`--sslrootcert` and `--sslmode verify-full`. Without a CA file the
verify modes use Node's default trust store (`sslrootcert=system` asks
for this explicitly). The CA file is read once; a missing file fails
before connecting.

Session limits, set inside the transaction: `statement_timeout`
(configurable), `lock_timeout = 5s`,
`idle_in_transaction_session_timeout = 60s`; `application_name` is a
startup parameter; one connection. Relations with an `ACCESS EXCLUSIVE`
lock granted to or awaited by another session (read from `pg_locks`
first) are not waited on: the lock-taking functions (`pg_get_expr`,
`pg_get_constraintdef`, `pg_get_indexdef`, `pg_total_relation_size`)
are skipped for them, their indexes are left out, and one
`table_locked` warning names them.

Permission-limited roles: the tables and columns queries are required
(failure aborts with a message saying flowerd needs pg_catalog read
access). Every other query runs in its own savepoint; on
`insufficient_privilege`, `undefined_function`, `feature_not_supported`
or `lock_not_available` it is rolled back to the savepoint, recorded as
a `catalog_query_denied` warning ("Could not read <what>: <reason>. The
diagram may be missing <consequence>.") and treated as empty. Table
sizes are a separate guarded query, so a role that cannot run
`pg_total_relation_size` loses sizes only.

Errors are sanitized (`maskCredentials` plus removal of the literal
password) and carry a hint for common causes: authentication failure,
`no pg_hba.conf entry` (SSL required or address not allowed),
certificate verification failure (check `--sslrootcert`), host name
mismatch, timeouts (network, VPN, security group), missing `CONNECT`,
lock and statement timeouts. The document's `database` block holds the
database name and server version only, never host, user or URL.

Queries, one per model section, all parameterized by the excluded
schema list:

- Tables: `pg_class` joined to `pg_namespace`, `relkind` in
  `r, p, v, m, f`, with `obj_description`, `reltuples`,
  `relispartition`, `pg_get_expr(relpartbound)`.
- Sizes (separate, guarded): `pg_total_relation_size`.
- Inheritance and partitions: `pg_inherits`.
- Columns: `pg_attribute` with `attnum > 0` and not dropped,
  `format_type`, `attnotnull`, `attidentity`, `attgenerated`,
  `pg_get_expr` over `pg_attrdef`, `col_description`.
- Constraints: `pg_constraint` with `conkey` and `confkey` arrays
  resolved to column names, `confdeltype`, `confupdtype`,
  `confmatchtype`, `condeferrable`, `condeferred`, and
  `pg_get_constraintdef` for check and exclusion.
- Indexes: `pg_index` with `pg_get_indexdef`, `indisunique`,
  `indisprimary`, `pg_get_expr(indpred)`, access method name.
- Types: `pg_type` with `typtype` in `e, d, c`, `pg_enum` labels in
  `enumsortorder`, composite fields from `pg_attribute`.
- Sequences: `pg_sequence` joined through `pg_depend` with
  `deptype = 'a'` to the owning column. Identity-backing sequences
  (`deptype = 'i'`) are excluded: they are an implementation detail of
  identity columns, which carry the `identity` flag instead.
- View dependencies: `pg_rewrite` joined to `pg_depend` where
  `deptype = 'n'`, excluding self-references.
- Extension-owned objects: `pg_depend` with `deptype = 'e'`, used as
  an exclusion set.

### 6.2 Dump extractor

Input: a file produced by `pg_dump --schema-only` (plain format).
Parser: `libpg-query`, run in Node only, never in the browser. Steps:

1. Strip psql meta-commands (lines starting with `\`) and
   `SET`/`SELECT pg_catalog.set_config` preamble statements.
2. Parse to the raw parse tree.
3. Walk `CreateStmt`, `AlterTableStmt` (ADD CONSTRAINT, ALTER COLUMN
   SET DEFAULT, ATTACH PARTITION, INHERIT), `IndexStmt`, `CommentStmt`,
   `CreateEnumStmt`, `CreateDomainStmt`, `CompositeTypeStmt`,
   `ViewStmt`, `CreateTableAsStmt` for materialized views,
   `CreateSeqStmt`, and `AlterSeqStmt` for `OWNED BY`.
4. Resolve unqualified names using the `search_path` set in the dump
   (pg_dump emits qualified names, so this is a fallback).
5. Emit the same model as the live extractor, with row estimates and
   sizes null and view dependencies derived by scanning view queries
   for referenced relation names. Statements outside the model
   (functions, triggers, grants, policies, casts, extensions, ownership
   and session settings) are skipped without a warning; a statement
   kind the walker does not recognize is skipped with a warning.

A parse failure, or a statement the walker fails to interpret,
reports the statement text and line and aborts; flowerd does not
guess around syntax errors.

## 7. Inference

Runs in `packages/core` after extraction, in both modes, and writes the
`analysis` block. Every rule is deterministic and unit-tested.

- Cardinality. Each foreign key yields a relationship. The referencing
  side is "many" unless a unique constraint or unique index covers
  exactly the FK columns, in which case it is "one". Partial unique
  indexes and unique indexes with an expression key do not count. The
  referencing side is optional if any FK column is nullable, else mandatory. The
  referenced side is always "one" and is drawn mandatory (a referenced
  row exists for every non-null reference).
- Junction tables. A table with exactly two non-audit foreign keys
  whose column union is exactly its primary key (so each lies within
  the primary key). Further foreign keys are allowed only if they are
  audit relationships, and at most two further columns may exist
  besides foreign-key columns and columns whose names match the audit
  patterns. Recorded with the two endpoint tables so the explorer can
  draw a single many-to-many edge when the table is collapsed. The
  focus table of a focus view is never collapsed, and neither is a
  junction that is itself the target of a foreign key.
- Audit relationships. Foreign keys whose local column name matches a
  configurable pattern list, default
  `^(created|updated|modified|deleted|approved|assigned)_by(_id)?$`
  and `^(owner|author)_id$`. Flagged `audit: true`.
- Hubs. Tables whose inbound FK count is at least 8 or in the top 2%
  of inbound degree, whichever set is larger. Flagged with the count.
- Clusters. Tier one is the Postgres schema. Within any schema with
  more than 25 tables, not counting partitions, run Louvain community
  detection (`graphology-communities-louvain`, fixed seed, resolution 0.5 by
  default, configurable as `clusterResolution`; 1.0 splits simple
  chains of related tables into several clusters) on the undirected FK
  graph with audit edges removed and hub tables removed, then attach
  each hub and each isolated table to the cluster it has most edges
  to, or to a per-schema "unlinked" cluster. Partitions are folded
  into their root partitioned table: they take no part in Louvain,
  naming or the hub percentile denominator, their foreign keys count
  as the parent's edges, and they join the parent's cluster. Views and
  materialized views attach to the cluster in their schema that most
  of their view-dependency targets belong to (ties go to the smallest
  cluster id in code-unit order), and go to "unlinked" only when they
  reference nothing clustered. Each
  cluster is named after its hub when it contains one (the
  highest-degree hub if several), else the longest common table-name
  prefix shared by at least 60% of its members, else the most
  frequent leading name token (the part before the first underscore)
  when at least 40% of members share it, else its highest-degree
  member. Trailing
  numeric suffixes are stripped from the name (`campaign_note_37`
  becomes `campaign_note`). When two clusters in the same schema
  derive the same name, the later one (in community order) is named
  `<name> (<member>)` after its highest-degree member whose name is
  not the shared name, for example `invoice (invoice_note_7)`, or
  `<name> (2)`, `<name> (3)` when no member name gives a free label;
  display names within a schema are always unique. Its id
  keeps the `-2` suffix form (`crm:invoice-2`). The same name in
  different schemas is left as is.
  Clusters smaller than 3 tables merge into their best-connected
  neighbour. Output is stable across runs on the same input because
  the seed is fixed and nodes are inserted in sorted order.
- Importance. `log2(1 + inDegree + outDegree) + 0.25 * log10(1 + rowEstimate)`
  with row estimate treated as 0 when null. Used for map emphasis,
  neighbour-cap ordering, and search ranking.
- Cluster edges. For every pair of clusters, the count of FK
  relationships between them, split into audit and non-audit.

## 8. Layout

All layout runs in the browser in a Web Worker so the UI never blocks.
ELK (`elkjs`) is loaded through its worker entry; Nuxt bundles the
worker as a separate asset, which works in both modes.

### 8.1 Map layout

Input: clusters as nodes, cluster edges as weighted edges. ELK layered
places clusters left to right. Inside each cluster, tables are tiles
on a compact grid ordered by importance, so the biggest tables sit at
the top-left of their cluster. Inter-cluster edges are drawn as
ribbons whose width scales with the FK count, between cluster
boundaries, not between tiles. Table-to-table edges are not drawn on
the map. This stays cheap at any size and cannot become a hairball.

### 8.2 Focus layout

Input: the focus table plus its neighbourhood to depth d (1 by
default, 1 to 3), capped at N tables (default 40) chosen by
importance, with the remainder summarized per side as "+k more".
Hidden tables, collapsed junctions and audit edges are applied before
layout, so what is laid out is exactly what is drawn.

ELK layered, direction RIGHT, one ELK port per column that
participates in a drawn edge, `portConstraints: FIXED_ORDER` with
ports ordered by column ordinal, orthogonal edge routing, node sizes
taken from the measured table box. Referenced tables go to the left of
the focus table and referencing tables to the right by default, which
reads as "parents left, children right".

Stability: a layout result is cached per view key (focus, depth,
filters, hidden set). When depth increases or a hub expands, the
previous positions are passed as ELK interactive-mode seeds so
already-visible tables keep their relative order. The transition
between layouts is animated over 250 ms.

Opening transform: a new focus view (a new focus table or depth)
opens on the focus table and its direct (1-hop) neighbours when they
fit at 60% or larger, at the scale that fits them (at most 100%).
Otherwise it opens at 85%, as a viewport-sized window centred on the
focus table and clamped inside the scene (the whole scene when it fits
at 85%). This opening scale is separate from the
level-of-detail thresholds in §10: at 40% boxes are drawn in full but
their text is only a few pixels high. F and a background double-click
fit the whole scene.

Hubs: a hub table's inbound edges from tables outside the current
view are not laid out; the table shows a badge with the count. Clicking
the badge expands the hub's referencing tables as a new view (the
hub becomes the focus with depth 1).

Self-referencing foreign keys are drawn by the renderer as a loop on
the right edge of the table from the FK row to the PK row, not routed
by ELK.

### 8.3 Performance spike

Before the focus layout is finalized, measure ELK in a worker on the
committed synthetic fixture (500 tables, roughly 1,500 FKs, 12 columns
average): full-graph layout with ports, and depth-2 neighbourhoods of
the five highest-degree tables. The spike decides whether a "whole
cluster" view (lay out every table in one cluster) can be offered. The
map and focus views do not depend on the spike's outcome.

## 9. Explorer UI

### 9.1 Layout of the page

- Top bar: database name and extraction time, mode badge (live or
  static), search button, theme toggle, "Report" link to the
  extraction warnings.
- Left rail (collapsible): cluster tree with table counts, each table
  showing its kind glyph and importance dot. Clicking a cluster frames
  it on the map; clicking a table enters focus.
- Canvas: map view or focus view. Pan with drag or wheel, zoom with
  pinch or Ctrl-wheel, fit-to-view button, minimap in the corner.
- Right inspector (collapsible): details for the selected table,
  column, relationship or cluster.
- Bottom status strip: counts of shown and hidden tables and edges,
  active filters as removable chips.

### 9.2 Interactions

- Command palette (Cmd/Ctrl-K): fuzzy search over table names, column
  names, comments and type names, ranked by match quality then
  importance. Match quality is tiered: exact name, then prefix, then
  a match after a word boundary (`_` or `.`), then any substring, then
  fuzzy matches by score; a plural query also matches its singular
  (`users` finds `user_id`) just below the same tier. Nothing fuzzy
  matches is dropped: letters picked out one by one across a long name
  rank below every substring match. Query syntax: `schema.table`, `table.column`,
  `col:` prefix to search columns only, `type:` to search column
  types. Enter focuses the selected table; Shift-Enter adds it to a
  path query.
- Hover on a table highlights its edges and the connected columns on
  both ends; everything else fades. Hover on an edge shows a tooltip
  with the constraint name, column pairs, cardinality and actions.
- Click selects and populates the inspector. Double-click or Enter
  focuses. Esc returns to the previous view.
- Depth control: plus and minus keys or a 1 to 3 slider.
- Find path: pick two tables (inspector button or palette). flowerd
  computes up to 5 shortest FK paths with audit edges excluded by
  default, lists them in the inspector, and highlights the chosen
  path on the canvas.
- Keyboard navigation in focus view: arrow keys move selection among
  visible tables by position; Tab cycles columns in the inspector;
  F fits; M returns to the map; H toggles hidden tables; A toggles
  audit edges; J toggles junction collapse.
- Inspector for a table: kind, comment, row estimate and size, cluster,
  columns with PK, FK, unique, index, not-null and default badges and
  type, constraints, indexes, inbound and outbound references as
  clickable lists, partition and inheritance relations, a DDL excerpt
  built from the model, and a personal note field.
- Inspector for a column: type, nullability, default, comment,
  constraints it participates in, indexes covering it, and the FK
  relationship if any.

### 9.3 View state in the URL

Query parameters on `/`:

- `view`: `map` or `focus`.
- `t`: focus table id.
- `d`: depth (1 to 3).
- `sel`: selected object id.
- `c`: framed cluster id (map).
- `path`: two table ids separated by a comma, plus `pi` for the chosen
  path index.
- `audit`, `junction`, `views`: `0` or `1` toggles for audit edges,
  junction collapse, and showing views. View dependencies are off by
  default; only `views=1` turns them on.
- `q`: palette query when the palette is open.

Changing state pushes history entries, so browser back and forward
walk the exploration trail. Copying the URL reproduces the view.

### 9.4 Personal state in localStorage

Keyed by the catalog fingerprint, so a regenerated database with the
same structure keeps the reader's state and a changed one starts
clean (with an offer to import the previous key's notes). The
database name is stored with the state, and the import is offered only
from a key saved for the same database name: every static build opened
from disk, and every local serve, shares one browser origin, so
unrelated databases see each other's keys. State saved without a name
is not offered. The
fingerprint covers structure only: it excludes the server version,
extraction source and time, warnings, statistics (row estimates and
sizes), schema owners, and view column types (a dump cannot know
them), and it is independent of key and array order. A live
extraction and a dump of the same database share it when both carry
the same database name and the dump's expression texts match what the
server prints. State:

- hidden table ids
- pinned table ids (always included in focus views when within depth)
- notes per table and per column (plain text)
- renamed clusters
- theme, rail and inspector collapsed state
- last view URL, offered as "resume" on next open; the current view is
  recorded on every navigation, including while the offer is showing,
  and navigating anywhere withdraws the offer

Nothing is sent anywhere. localStorage access is wrapped so the page
works when storage is unavailable.

## 10. Visual design and notation

Notation: crow's foot (Information Engineering). At the referencing
end: crow's foot, with a circle for optional and a bar for mandatory.
At the referenced end: a bar for mandatory one. One-to-one
relationships use a bar at both ends. Collapsed junction tables draw
crow's feet at both ends. View dependencies are dashed with no end
marks. Partition and inheritance links use a hollow triangle at the
parent.

Table box: a header stripe in the cluster hue, the table name, a
schema prefix in muted text when more than one schema is shown, and a
kind glyph for views, partitions and foreign tables. Rows: a key glyph
for primary key columns, a link glyph for foreign key columns, the
column name, the type in a muted monospace, a filled dot for not-null,
an index mark when the column leads an index. Audit columns are
rendered in a muted tone. Columns beyond 20 are folded behind
"+k columns" and expand on click.

Level of detail by zoom: full boxes above 40%; names only between
15% and 40%; flat rectangles with no tile text below 15% zoom. On the
map, cluster overview labels (collision-placed) are drawn at constant
screen size at every zoom below 40%, where cluster header text is not
drawn, so a large map that opens below 15% is still readable. Edges
switch to single-pixel lines without end marks below 40%. Off-screen
elements are not rendered. These thresholds decide what is drawn at a
zoom, not the zoom a view opens at: a focus view opens on its focus
and direct neighbours at 60% or more, else at 85% (§8.2).

Typography: Inter for text, JetBrains Mono for types and identifiers,
both bundled locally so the static build works offline. Colour: a
muted categorical palette for cluster hues, neutral grey edges, one
accent for selection and highlighted paths, with light and dark
themes following the system preference and a manual override.
Contrast meets WCAG AA in both themes.

## 11. Error handling

- Live mode connection or authentication failure: the page renders an
  error panel with the sanitized driver message (password removed), the
  host and database name, and a hint listing the common causes.
- Live mode partial failure (for example, permission denied on one
  catalog): the extractor records a `catalog_query_denied` warning and
  continues; the Report view lists what is missing (see 6.1). The error
  panel shows the extractor's hint when it has one.
- Dump parse failure: the CLI exits non-zero with the statement and
  line; the explorer is not built.
- Static mode missing or invalid `schema.json`: error panel with the
  validation errors.
- A database with no foreign keys: the map groups by schema and name
  prefix; focus views show the table alone with a notice.
- Worker failure during layout: the view falls back to a grid layout
  with straight edges and shows a non-blocking notice.

## 12. Testing

- `packages/core` unit tests with Vitest: inference rules on
  hand-built graphs; model validation; dump extractor on the
  committed Pagila dump; live extractor against a Postgres container
  loaded with Pagila (skipped when Docker is unavailable, run in CI).
  Both extractors must produce an identical catalog block for Pagila
  except for the fields documented as null in dump mode.
- Layout: request builders tested for port ordering and neighbour
  capping; a worker integration test asserts determinism (same input,
  same positions).
- Explorer component tests: table box rendering at each level of
  detail, crow's-foot marks for every cardinality combination, URL
  state round-trip.
- Playwright end-to-end on the generated static site for Pagila and
  the synthetic 500-table fixture: open map, search, focus, change
  depth, find path, reload the URL and get the same view, dark mode.
- Performance budgets on the synthetic fixture, enforced in the e2e
  run: map first paint under 1 s, depth-2 focus layout under 300 ms,
  pan at 60 fps measured by frame timing.
- Fixtures committed: Pagila schema dump, a synthetic schema generator
  with a fixed seed producing 500 tables across 6 schemas with hubs,
  junctions and audit columns, and a tiny 6-table schema for component
  tests. Company dumps used locally live under `fixtures/local/`,
  which is gitignored.

## 13. CLI

```
flowerd extract <connection>              -o schema.json
flowerd extract --dump schema.sql         -o schema.json
flowerd check   <connection>                        # connection, role, TLS and catalog-access report
flowerd build   --schema schema.json      -o dist/
flowerd serve   <connection>                        # live mode dev server
flowerd analyze --schema schema.json               # prints clusters, hubs, junctions, warnings
```

Options shared by `extract`: `--include-schema`, `--exclude-schema`,
`--audit-pattern` (repeatable), `--hub-threshold`.

Connection flags (`extract`, `check`, `serve`): `--url` (any connection
string form; default `DATABASE_URL`), `--host`, `--port` (`--db-port`
for `serve`, whose `--port` is the HTTP port), `--dbname`, `--user`,
`--sslmode`, `--sslrootcert`, `--connect-timeout`,
`--statement-timeout`. The password comes only from `PGPASSWORD`,
`~/.pgpass`, the connection string, `--password-prompt` (TTY, no echo)
or `--password-stdin` (first line of stdin); there is no
`--password <value>` flag, and passing one is an error that does not
echo the value.

`serve` resolves the connection and passes it to the server process
through its environment only: every field except the password as JSON
in `NUXT_DATABASE_CONNECTION`, the password in `PGPASSWORD`; connection
URLs are not passed on. The live API route resolves it with the same
`resolveConnection`.

`check` connects as `extract` does and prints the server version,
database, current user, superuser and write privileges (warning: "this
role can modify data; flowerd only reads, but a read-only role is
recommended"; schemas where PUBLIC holds CREATE are named with the
REVOKE that removes it), whether the session and the role default are
read-only, whether the server is a replica, the TLS protocol and whether
the certificate and host name were verified, the session limits, and
which catalog reads are denied. Exit 0 on success; never prints the
password.

## 14. Toolchain and conventions

- TypeScript strict everywhere. Node 24. pnpm workspace.
- Nuxt 4.6 (latest stable at design time), Vue 3.5, elkjs 0.12,
  graphology 0.26 with graphology-communities-louvain 2.0, libpg-query
  18.1, postgres 3.4, Vitest 5, Playwright 1.64. Exact versions are
  pinned in lockfile; these are the floors.
- ESLint with the Nuxt config; Prettier formatting.
- No machine-specific paths in the repo. No company schema committed.
- Specs under `docs/superpowers/specs/`, plans under
  `docs/superpowers/plans/`.

## 15. Out of scope for this spec

- Schema diffing between two extractions.
- Editing the schema or generating DDL.
- Data browsing or row sampling.
- Authentication for the live-mode server.
- Databases other than PostgreSQL.
- Shared, server-side saved views (localStorage only by decision).
