# verdant agent context design

Date: 2026-11-04
Status: implemented on `feat/agent-context`; amended during execution (the plan's execution notes list the changes)
Builds on: `2026-10-15-verdant-design.md` (the base spec) and `2026-10-16-verdant-cleanup-lens-design.md` (the findings engine).

## 1. Purpose

Make schema understanding cheap and correct for AI agents working on data-intensive systems, without losing the human's ability to see what the agent was told. The explorer already gives people an "overview first, then zoom" path through a large schema. This stage gives agents the same path, from the same document, so a reviewer can open the explorer at the exact view an agent reasoned from.

Success criteria:

- An agent can learn the shape of a 500-table database in under 1,000 tokens, then the neighbourhood of one table in under 500, without a database connection.
- Every answer is deterministic for a given document and query, states its provenance, and separates declared foreign keys from implied relationships.
- Every answer carries a deep link into the explorer that shows the same view.
- Both a CLI command and an MCP server expose the same queries from one core module.

Non-goals for this stage: writing notes or comments back to the database or repository, checking agent-written SQL against the graph, comparing two extractions, and any LLM call inside verdant. These are later stages (§9).

## 2. Principles

1. **Progressive disclosure.** Overview answers name clusters and hubs, not tables. Focus answers include a neighbourhood, not a cluster. Every answer ends with what it left out and the query that fetches it, so an agent spends tokens only where it decides to.
2. **Budgeted and deterministic.** Each query takes a budget in approximate tokens. Truncation follows a fixed importance order, the same `importance` scores the map uses, so two runs give the same answer and a human can predict what the agent saw.
3. **Provenance on every answer.** The first line states the database name, extraction date, source (`live` or `dump`) and whether usage statistics were read. Declared and implied relationships are labelled differently and never merged.
4. **Same document as the explorer.** The agent reads the file that `verdant extract` or `verdant build` wrote. What a reviewer sees in the explorer is what the agent was told.

## 3. Core module

`packages/core/src/context/` answers queries from a loaded document. It is pure: document and query in, `ContextAnswer` out, no I/O. It is exported from both `@verdant/core` and `@verdant/core/browser`, so the explorer may reuse it later.

### 3.1 Answer model

```
ContextAnswer {
  provenance: { database, extractedAt, source, stats: 'read' | 'partial' | 'none', fingerprint, stale: boolean }
  query: { kind, args }
  sections: Section[]          // typed per query kind, see §4
  omitted: Omission[]          // { what: string, query: string }  e.g. "12 more clusters", "verdant context overview --budget 2000"
  explorerUrl: string          // view state as the explorer encodes it, relative to the site root
  tokens: number               // estimate of the rendered text: characters / 4
}
```

Formatters render an answer to `text`, `md` or `json`. Text and Markdown are for prompts; JSON is for harnesses that build their own prompts. The JSON form is the answer object itself.

### 3.2 Budget and truncation

`budget` is an approximate token count (characters over four, measured on the text rendering). The default is per query (§4). Truncation is applied in a fixed order per query, lowest-importance items first, and the provenance line, the first section's header and the `omitted` footer are never truncated. An answer whose minimal form exceeds the budget is returned in minimal form with `tokens` above the budget; it is never cut mid-item.

The footer lists what was left out (items dropped and detail lines stripped, per section) followed once by the query that returns the full answer, which carries the budget that fits it: the untruncated size rounded up to the next 100. A section emptied by the budget prints how many items were omitted rather than "(none)", and an item whose detail lines were stripped ends in " …". A truncation step that would leave the answer no shorter is not applied, so no answer is longer than the untruncated one.

Importance comes from the document's `analysis.importance` for tables and from the ranking already used by the map for clusters and hubs. Ties break by id, so the order is stable.

### 3.3 Staleness

An answer is `stale` when `extractedAt` is older than the stale threshold (default 7 days, configurable). Staleness adds a warning line to the provenance header. It never blocks an answer.

## 4. Queries

All queries take `budget`. Table ids are the document's `schema.name` ids. Partitions fold to their root as in the explorer: a partition id resolves to its root, and the answer says so.

### 4.1 overview

Default budget 800. Sections, in order:

1. Schemas with table and view counts.
2. Clusters in importance order: name, hub table (or the top member by importance when the cluster has no hub), table count, summed row estimate and size, and the two or three strongest cluster edges with their relationship counts.
3. Top hubs with inbound counts.
4. Junction tables.
5. Findings summary by rule and severity, with the usage-statistics coverage line first and a confidence breakdown per rule when any finding is below high confidence (only when the document has findings).

Truncation order: cluster edges, then junctions, then clusters from the bottom of the list (never below five), then hubs. Explorer link: the map.

### 4.2 focus

Arguments: table id, depth 1 to 3 (default 1). Default budget 500 at depth 1, 1,200 at depth 2, 2,500 at depth 3. Sections:

1. The table: schema, kind, comment, row estimate, size, cluster.
2. Columns: name, type, nullability, default, identity or generated marker, comment.
3. Keys and constraints: primary key, unique, check and exclusion constraints, with definitions.
4. Indexes: columns or expressions, uniqueness, method, predicate. An index that backs a primary key or unique constraint is already named with the keys and is not listed again.
5. Neighbourhood: each related table within the depth, with the join columns, cardinality, direction, and a label of `fk` for a declared foreign key or `implied` for an implied relationship. Related tables are grouped by hop distance, nearest first, and ordered by importance within a group. Each relationship is listed once: under the table that holds the foreign key, or under the target when the focus table holds it.
6. Findings on the table (when present), each with severity, confidence and evidence lines.

Truncation order: findings evidence lines, then related tables from the farthest hop group inward (direct relations never below five), then the join lines of the remaining direct relations, then indexes, then column comments and defaults, then findings. Explorer link: the focus view at the same depth, with `views=1` when the answer lists a view among the related tables, since the explorer hides views by default.

### 4.3 path

Arguments: two table ids. Default budget 400. Returns the shortest path through declared foreign keys as an ordered join list (`a.col = b.col` per hop, with cardinality), then up to two alternative paths of the same length; paths with fewer audit relationships are listed first. If no declared path exists the answer says so and lists implied relationships that would connect the tables in a separate, labelled section. Implied edges never appear inside a declared path. Explorer link: the find-path view.

### 4.4 search

Argument: a query string. Default budget 300. Matches table and column names with the explorer's search index (`fuzzysort`, same scoring) and returns up to 20 results: id, kind (the catalog kind of a table hit: `table`, `view`, `materialized_view`, `partitioned`, `partition`; `column`; or `type` for a matching user-defined type), cluster, and for columns the table and type. Explorer link: the map with the palette query set.

### 4.5 findings

Argument: a table id, or a cluster id or a cluster name that exactly one cluster carries (an ambiguous name is an error listing the candidate ids). Default budget 600. Returns the findings for that subject with severity, confidence and evidence lines, sorted as the findings panel sorts them. For a cluster, findings are grouped by table in importance order. Explorer link: the focus view (table) or the map with the cleanup lens on (cluster).

## 5. Document discovery and sources

Both surfaces find the document in this order: `--schema <path>`, `VERDANT_SCHEMA`, `./verdant/schema.json`, `./schema.json`. A missing document is an error that lists the paths tried and the `verdant extract` command that would create one.

With `--live`, or with any of the connection flags of `extract` (`--url`, `--host`, `--dbname`, `--user`, `--sslmode`, `--sslrootcert`, `--password-prompt`, `--password-stdin`), the command extracts a fresh document first, writes it to `--schema`, else `VERDANT_SCHEMA`, else the discovered path (or `./verdant/schema.json` when none exists), then answers. `DATABASE_URL` and the `PG*` variables fill in connection settings as for `extract` but never trigger a live read on their own, so an agent's environment cannot start a connection unexpectedly. The same credential rules apply: no `--password` flag, errors masked, nothing but the database name in the document.

## 6. CLI

```
verdant context overview                      [--schema] [--format text|md|json] [--budget N] [--stale-days N] [--live | connection flags]
verdant context focus    <table> [--depth 1-3]
verdant context path     <from> <to>
verdant context search   <query>
verdant context findings <table | cluster>
```

Exit codes: 0 with an answer; 2 for an unknown table or cluster, with the error naming the nearest search matches so an agent can correct itself in one step, and for an invalid argument; 1 for a missing or unparseable document; connection failures exit 2 through the same masked errors as `extract`. A missing required positional (`focus` without a table, `path` with one) exits 1 through citty's own usage error, before the command runs.

`--format text` is the default; `md` is the recommended form for prompts; `json` is the answer object.

## 7. MCP server

`verdant mcp` runs a stdio server with the official MCP SDK, exposing five tools named `overview`, `focus`, `path`, `search` and `findings` with the arguments of §4. The dependency lives in the CLI package only; core and the browser entry stay free of it.

- The document is loaded once at startup and watched; a re-extraction is picked up without a restart, and a rewrite that does not parse keeps the previous document with a notice on stderr. The load uses the discovery order of §5 and the same `--live` or connection flags for a live first read.
- Only protocol frames go to stdout; notices go to stderr. The server exits when the client closes stdin, and on SIGINT or SIGTERM.
- Each tool result carries the Markdown rendering as text content and the JSON answer as structured content, so a model and a harness both get their form in one call.
- Tool descriptions state the usage rule: call `overview` first, then `focus` or `path`, and `search` when an id is unknown. Each description also says the answer is a budgeted view and names the `omitted` footer.
- Errors are returned as tool errors with the same messages as the CLI. Credentials never appear in results.

## 8. Explorer link

Each answer includes `explorerUrl`, the view state as the explorer's URL encoding already defines it, relative to the site root. Markdown and text renderings print it as the last line; JSON carries it as a field. No explorer change is needed: the map, focus, find-path and palette views are all URL-addressable today. When the document was found on disk next to a `.verdant-build` marker, the link is made absolute to that site's `index.html`.

## 9. Error handling

- Unknown table or cluster: exit 2 and the nearest matches from `search`.
- Partition id: resolved to the root with a note in the answer.
- Missing document: paths tried and the command to create one.
- Stale document: a warning line, never a refusal.
- Document from a newer version with unknown finding rules: accepted, with the rule shown by its raw name. Not built in this stage: `FindingRuleSchema` is still a closed enum and the item stays open in `docs/STATUS.md`; the context queries already print an unlisted rule by its raw name once the schema accepts it.
- Live extraction failure: the existing masked error; an error that contains the password is withheld entirely.

## 10. Testing

- **Fixtures.** `tiny` for exact expected text, `pagila` for realistic shape, `synthetic-500` for budgets.
- **Snapshots.** Text and Markdown renderings of every query on `tiny` and `pagila` are snapshot-tested, so a change in what an agent sees is a visible diff in review.
- **Determinism.** Each query runs twice per fixture and the renderings are compared byte for byte.
- **Budgets.** On `synthetic-500`, the default budgets hold (overview under 800, focus depth 1 under 500) and `tokens` never exceeds a requested budget except in the minimal-form case, which is tested explicitly. Truncation order is asserted by shrinking the budget stepwise and checking which section shrinks.
- **Paths.** Shortest path, equal-length alternatives, no declared path with implied candidates, and partition folding.
- **Discovery and sources.** Each discovery step, the missing-document error, and a live read against a Docker container with the read-only role, reusing `packages/core/test/helpers/docker-pg.ts`.
- **MCP.** End to end over stdio with the SDK client against `tiny`: tool listing, each tool's text and structured content, an unknown-id error, and the file-watch reload after rewriting the document.
- **Invariants.** The browser entry still imports no Node modules; the explorer client imports only from `@verdant/core/browser`; no fixture changes.

## 11. Later stages (not built here)

- **Shared annotations.** Team notes and cluster names as a committed artifact that both the explorer and the context queries read; decide the format before anything writes it.
- **Query grounding.** Check an agent's SQL joins against the relationship graph and report joins with no declared or implied relationship behind them.
- **Change review.** Build on the baseline comparison already specified: before and after neighbourhoods, hub tables touched, findings introduced by a migration.
- **Decision trails.** Record the sequence of context queries an agent made during a task and show it in the explorer. The `explorerUrl` on every answer is the first step toward this.
