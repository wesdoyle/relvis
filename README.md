# verdant

verdant turns a PostgreSQL schema into an interactive ERD explorer. See docs/superpowers/specs.

The repository holds the schema extraction and analysis core (`packages/core`), the `verdant` command (`packages/cli`) and the explorer UI (`apps/explorer`).

The explorer opens on a map of the schema: tables grouped into clusters by schema and by their foreign keys. Pick a table (click, the rail, or the ⌘K/Ctrl-K palette) to focus it with its neighbours, drawn in crow's-foot notation.

| | Light | Dark |
|---|---|---|
| Map (Pagila) | ![Pagila map, light theme](docs/images/pagila-map-light.png) | ![Pagila map, dark theme](docs/images/pagila-map-dark.png) |
| Focus on `film` | ![film focus view, light theme](docs/images/film-focus-light.png) | ![film focus view, dark theme](docs/images/film-focus-dark.png) |

## Install

Requires Node 24 and pnpm 10.

```
pnpm install
```

## CLI

```
verdant extract (<connection> | --dump schema.sql) [-o schema.json]
                [--include-schema s]... [--exclude-schema s]... [--audit-pattern regex]...
                [--hub-threshold 8] [--name db]
                [--no-stats] [--unused-days 90] [--min-window-days 30]
verdant check   <connection>
verdant build   --schema schema.json [-o dist]
verdant serve   <connection> [--port 3000] [--prod]
verdant analyze --schema schema.json
verdant findings --schema schema.json [--format text|md|json] [--category cleanup] [--min-severity low|medium|high]
verdant context overview | focus <table> [--depth 1-3] | path <from> <to> | search <query> | findings <table|cluster>
                [--schema schema.json] [--format text|md|json] [--budget N] [--stale-days 7] [--live | <connection>]
verdant mcp     [--schema schema.json] [--stale-days 7] [--live | <connection>]

<connection>:   [--url postgres://... | jdbc:postgresql://... | "host=... dbname=..."]
                [--host h] [--port 5432] [--dbname db] [--user u]
                [--sslmode disable|prefer|require|verify-ca|verify-full] [--sslrootcert ca.pem]
                [--connect-timeout 10] [--statement-timeout 60]
                [--password-prompt | --password-stdin]
```

`serve` uses `--port` for the HTTP port, so its database port flag is `--db-port`. There is no `--password` flag: see [Connecting to a hosted database](#connecting-to-a-hosted-database).

From a checkout, run `verdant` as `node packages/cli/bin/verdant.mjs` from the repository root. `verdant <command> --help` lists each command's options. Exit codes: 0 on success; 2 for invalid input (arguments, schema document, refused output directory) and extraction errors; 1 when the explorer build fails, and for `context` and `mcp` when no schema document is found or it does not parse; 130 when interrupted with Ctrl-C.

## Extract

Write a schema document (`schema.json`) from a live database or from a `pg_dump --schema-only` file:

```
node packages/cli/bin/verdant.mjs extract --url postgres://... -o schema.json
node packages/cli/bin/verdant.mjs extract --dump packages/core/fixtures/pagila-schema.sql -o schema.json
```

Commands are run from the repository root. Options: `--include-schema`, `--exclude-schema`, `--audit-pattern`, `--hub-threshold`, `--name`, `--no-stats`, `--unused-days`, `--min-window-days`, plus the connection flags above. Without `-o` the document is written to stdout. `DATABASE_URL` is used when `--url` is omitted, and the standard `PG*` variables fill in anything not given (see below). Errors exit with code 2.

Extraction runs only `SELECT`s against `pg_catalog`, inside one repeatable-read, read-only transaction. The document records the database name and server version, never the host, user or connection string.

## Analyze

Print clusters, hubs, junction tables, audit relationships and extraction warnings:

```
node packages/cli/bin/verdant.mjs analyze --schema schema.json
```

## Finding cleanup candidates

A live extraction also reads the server's cumulative usage counters (`pg_stat_user_tables`, `pg_stat_user_indexes` and `pg_stats`) in the same read-only transaction, and `verdant` derives cleanup findings from them: unused, write-only, static, empty, orphan and backup-named tables, unused indexes and dead views. A dump extraction has no counters, so only the structure-based findings appear. Pass `--no-stats` to skip reading the counters.

The statistics views need no `SELECT` on your tables, so a read-only role can read them; only the column statistics (`pg_stats`) are limited to columns the role may select. A query the role cannot run is skipped with a warning, and `verdant check` shows which counters the role can read and which it cannot on its `usage stats` line.

The counters cover the period since the last statistics reset (before PostgreSQL 15, also since the last server restart). On a read replica they do not include writes made on the primary, so the write-based findings (write-only, static, and empty by live-row count) are skipped there, and an unused table on a replica means no reads on that replica. The first line of every report says what period the counters cover and where they were read.

```
node packages/cli/bin/verdant.mjs extract --url postgres://... -o schema.json
node packages/cli/bin/verdant.mjs findings --schema schema.json
node packages/cli/bin/verdant.mjs findings --schema schema.json --format md > findings.md
```

`--unused-days` (default 90) is how long an object must be unused to be reported, and `--min-window-days` (default 30) is the shortest counter window that gets high confidence. Findings are heuristics: each has a severity and a confidence, and a table that is only used by a job that runs less often than the window will look unused.

### Cleanup lens in the explorer

| | Light | Dark |
|---|---|---|
| Cleanup lens with the Findings tab (Pagila, counters read from a replica) | ![Pagila map under the Cleanup lens with the Findings tab open, light theme](docs/images/pagila-cleanup-light.png) | ![Pagila map under the Cleanup lens with the Findings tab open, dark theme](docs/images/pagila-cleanup-dark.png) |

1. Switch the lens in the top bar from Structure to Cleanup. Click it, or Tab to the lens group and use the arrow keys. Tiles and table boxes are shaded by how many cleanup findings they have. A table with a high-severity, high-confidence finding gets a dotted outline and a small ghost badge. A table with no usage counters is hatched.
2. Read the coverage line in the status bar. It says how long the counters cover, whether they were read from a primary or a replica, and the PostgreSQL version. For a document without usage statistics it says that only structure-based findings are shown.
3. Open the Findings tab in the right panel. Opening it under the Structure lens switches to Cleanup. Findings are grouped by rule, most actionable first, and can be filtered by minimum severity and by low confidence.
4. Click a finding to focus its table. The table box shows a one-line reason under its name, and the Inspector's Health section lists the evidence and the raw counters.
5. Dismiss a finding once you have checked it. Dismissals are saved in the browser for that schema; Show dismissed lists them again and Restore brings one back.
6. Copy as Markdown puts the findings currently listed on the clipboard (dismissed ones are left out), in the same format as `verdant findings --format md`.

## Schema context for agents

`verdant context` answers questions about a schema from the extracted document, in a form an AI agent (or a prompt) can read: short, deterministic, with provenance on the first line and a link to the explorer view that shows the same thing on the last. No database connection is needed to answer. The document is the one `verdant extract` or `verdant build` wrote, so a reviewer can open the explorer at the exact view the agent reasoned from.

The five queries:

- `overview`: the schema in words. Schemas with table and view counts; clusters by importance, each with its lead table (`hub` when analysis marks it as a hub, `top` for the most important member otherwise), table count, summed rows and size and its strongest edges to other clusters; hubs with inbound counts; junction tables; and a summary of the cleanup findings by rule and severity.
- `focus <table> [--depth 1-3]`: one table. Columns, keys and constraints, indexes, the related tables within 1 to 3 relationship hops with their join lines, and the findings on the table.
- `path <from> <to>`: how two tables join. The shortest path through declared foreign keys as one `a.col = b.col` line per hop with its cardinality, then up to two alternatives of the same length, routes with fewer audit relationships first. When nothing is declared it says so and lists the relationships that column names imply in a separate, labelled section.
- `search <query>`: the tables, columns and types whose names match, ranked as the explorer's palette ranks them, each with its cluster; a table hit shows its comment, or its catalog kind when it has none, and a column hit its type and table.
- `findings <table | cluster>`: the cleanup findings for a table or a cluster, with severity, confidence and evidence, in the order the explorer's findings panel lists them; a cluster's findings are grouped by table in importance order.

```
verdant context overview
verdant context focus public.film --depth 2 --format md
verdant context path public.customer public.film
verdant context search "payment" --format json
verdant context findings public --budget 300
verdant context overview --host localhost --dbname app --user me
verdant mcp --schema verdant/schema.json
```

The `path` example prints, for the Pagila fixture (`--schema packages/core/fixtures/pagila.json`; the committed fixture is older than seven days, so the real output also has the staleness warning described below as its second line):

```
pagila · extracted 2026-10-16 (dump) · usage stats read

Join paths from public.customer to public.film (shortest first)
- public.customer → public.store → public.inventory → public.film (3 hops)
    customer.store_id = store.store_id · many→one · fk
    store.store_id = inventory.store_id · one→many · fk
    inventory.film_id = film.film_id · many→one · fk
- public.customer → public.rental → public.inventory → public.film (3 hops)
    customer.customer_id = rental.customer_id · one→many · fk
    rental.inventory_id = inventory.inventory_id · many→one · fk
    inventory.film_id = film.film_id · many→one · fk

Explorer: ?path=public.customer%2Cpublic.film
```

**Finding the document.** `context` and `mcp` look for the document in this order: `--schema <path>`, the `VERDANT_SCHEMA` variable, `./verdant/schema.json`, `./schema.json`. When none is found the command exits 1 and prints the paths tried and the `verdant extract` command that would create one. With `--live`, or with any connection flag of `extract` (`--url`, `--host`, `--dbname`, `--user`, `--sslmode`, `--sslrootcert`, `--password-prompt`, `--password-stdin`, …), the command extracts a fresh document first, with usage statistics, writes it where discovery would find it (`--schema`, else `VERDANT_SCHEMA`, else the existing file, else `./verdant/schema.json`) and answers from that file; later calls without `--live` answer from the file without connecting. `DATABASE_URL` and the `PG*` variables fill in connection settings as they do for `extract`, but they never start a live read on their own, so an agent's environment cannot make a query connect to a database unexpectedly. The credential rules of [Connecting to a hosted database](#connecting-to-a-hosted-database) apply: no `--password` flag, masked errors, only the database name in the document. A connection failure exits 2.

**Budgets.** Every answer has a budget in approximate tokens (the length of the text rendering divided by four, whatever `--format` is given). The defaults are 800 for `overview`; 500, 1,200 or 2,500 for `focus` at depth 1, 2 or 3; 400 for `path`; 300 for `search`; 600 for `findings`. `--budget N` overrides the default. When the answer does not fit, whole items are removed in a fixed order, least important first: the overview drops cluster edges, then junction tables, then clusters from the bottom of the list but never below five, then hubs; focus drops findings evidence, then related tables from the farthest hop group inward keeping at least five direct relations, then the join lines of the direct relations, then indexes, then column defaults and comments, and the findings last. Nothing is cut inside an item. An item whose detail lines were stripped ends in ` …`, a section the budget emptied prints `- (N omitted)`, and an `Omitted:` footer lists what was left out and gives the command that returns the whole answer, with the budget it needs rounded up to the next hundred:

```
Omitted: 8 more findings; 14 detail lines for findings → verdant context findings public --budget 1300
```

A truncation step is only kept when it makes the answer shorter, so an answer that is already in its smallest form can come back over a small budget whole, with nothing omitted and no footer; `tokens` in the JSON form says how large it is. Two runs over the same document give byte-identical answers on the same day (the stale warning carries the document's age in days): every list is sorted, and ties in importance break on id.

**Provenance and staleness.** The first line names the database, the extraction date, the source (`live` or `dump`) and whether usage statistics were read (`usage stats read`, `usage stats partly read` when a statistics query was denied, `no usage stats`). A document older than `--stale-days` (default 7) adds a second line, `warning: this document is N days old; re-extract for current structure`; the answer is still given. A partition id resolves to its root, and the answer says so.

**Explorer link.** The last line is the explorer view that shows the same thing: the map for `overview`, the focus view at the same depth for `focus` (with `views=1` when the answer lists a view, since the explorer hides views by default), the find-path view for `path`, the map with the palette query for `search`, and for `findings` the focus view of the table under the cleanup lens, or the map with the cleanup lens on and the cluster selected. The link is relative (`?view=focus&t=public.film&d=2`), to be appended to any explorer URL. When the document sits next to a `.verdant-build` marker, that is, inside a `verdant build` output directory, the link is absolute to that site's `index.html`.

**Join lines in focus.** Related tables are grouped by hop distance, nearest first, and ordered by importance within a group. Each relationship is written once in the whole answer: under the table that holds the foreign key, or under the target when the focus table holds it. In `focus public.film`, `inventory.film_id → film.film_id` is listed under `public.inventory`, and `film.language_id → language.language_id` under `public.language`. A line gives the join columns, the cardinality (`many→one` or `one→one`), `optional` when the key columns are nullable, `fk` for a declared foreign key and `audit` when analysis classed the relationship as an audit one. A view in the neighbourhood lists the tables it reads. Indexes that back a primary key or unique constraint are shown with the keys and not again under Indexes. Implied relationships (matched by column name, with no foreign key behind them) appear only in `path`, in their own labelled section, never inside a declared path.

**Formats.** `--format text` (the default) is the plain form above; `md` is the recommended form for prompts, with a heading per section, the provenance in italics and the explorer link as a Markdown link; `json` is the answer object: `provenance`, `query`, `sections` (items with their `text`, `detail` lines and structured `data`), `omitted`, `explorerUrl` and `tokens`.

**Exit codes.** 0 with an answer; 2 for an unknown table or cluster (the error names the nearest matches, `unknown table "public.fil"; did you mean: public.film, public.film_list, …`), for an invalid argument and for a connection failure; 1 for a missing or unparseable document. A missing required positional (`focus` without a table, `path` with one) exits 1 through citty's own usage error.

### MCP server

`verdant mcp` runs a Model Context Protocol server over stdio that exposes the five queries as the tools `overview`, `focus`, `path`, `search` and `findings`, with the same arguments (`table` and `depth`, `from` and `to`, `query`, `subject`, each with an optional `budget`) and the same document flags as `context`. A tool result carries the Markdown rendering as text content and the JSON answer as structured content, so a model and a harness both get their form from one call. Errors are returned as tool errors with the CLI's messages. The tool descriptions tell the model to call `overview` first, then `focus` or `path`, and `search` when it does not know an id, and that each answer is a budgeted view ending in what was omitted.

The document is loaded once at startup and then watched. When the file is rewritten (by `verdant extract`, or by a `context --live` call that writes to the same path) the server reloads it without a restart; a rewrite that does not parse keeps the previous document and says so. Where the file cannot be watched the server polls it. Nothing but protocol frames is written to stdout: the serving line, reload messages and notices go to stderr. The server exits when the client closes its stdin, and on SIGINT or SIGTERM.

To add it to Claude Code:

```
claude mcp add verdant -- node /path/to/verdant/packages/cli/bin/verdant.mjs mcp --schema verdant/schema.json
```

A relative `--schema` is resolved against the directory the client starts the server in; give an absolute path when that is not the project directory.

## Static site

Build a static explorer for a schema document:

```
node packages/cli/bin/verdant.mjs build --schema schema.json -o dist/
```

`dist/` holds `index.html`, `schema.json`, `schema.js`, `assets/` and a `.verdant-build` marker file (`{"tool":"verdant","version":...}`). Every reference in it is relative, so the folder works when opened directly from disk (`dist/index.html`), hosted at the root of a site, or hosted under any subpath (for example `https://example.com/docs/schema/`). No server or database is needed at runtime. Deep links are query parameters on the page, such as `index.html?view=focus&t=public.film`. The build never writes the document into the explorer package; it goes straight into the output directory.

Before copying, `build` empties `-o` so no stale files from an earlier build remain, and writes the marker straight away, so a build interrupted while copying can simply be run again. It only empties a non-empty directory that contains a valid `.verdant-build` marker, that is, a previous verdant build. Any other non-empty directory is refused with exit code 2 and left untouched, even one that already has an `index.html`. After symlinks are resolved, it also refuses the root directory, the home directory, the working directory and its parents, and the explorer package; a symlink to a path that does not exist is refused before the build starts. An invalid schema document exits with code 2 before anything is built. A failed Nuxt build exits with code 1, and Ctrl-C exits with 130. Neither changes `-o`. Concurrent builds that use the same explorer install are not supported: they share its `.nuxt` and `.output` build directories.

Opening from disk (`file://`): browsers block `fetch()` and JavaScript modules on `file://` pages. The build therefore emits the app as one classic script, embeds the document in `schema.js` (`window.__VERDANT_SCHEMA__`, used instead of fetching `schema.json`), and runs the ELK layout worker from a Blob URL created from code embedded in the app script. Only `verdant build` output embeds the worker; `serve` and plain `nuxt build` load it as a separate module worker file, so their app code does not carry ELK. Checked in Chromium: the map and focus views use the ELK layout from `file://`, with no grid fallback. If a browser still cannot start the worker, the explorer falls back to a grid layout and says so in a notice. Per-browser state (theme, hidden tables) is stored in `localStorage`, which browsers may share across all `file://` pages or not persist at all.

## Live mode

Run the explorer against a database:

```
node packages/cli/bin/verdant.mjs serve --host localhost --dbname app --port 3000
DATABASE_URL=postgres://... node packages/cli/bin/verdant.mjs serve --prod
```

`serve` runs `nuxt dev`; `--prod` builds the explorer once and runs the production server (`.output/server/index.mjs`). The explorer reads the schema from `GET /api/schema`. `serve` resolves the connection itself (reading `.pgpass` or prompting if asked) and hands it to the server process through its environment only: every setting except the password as JSON in `NUXT_DATABASE_CONNECTION`, and the password in `PGPASSWORD`. Nothing goes on a child's command line, and `DATABASE_URL` is not passed on. Prefer `DATABASE_URL`, `PGPASSWORD` or `.pgpass` over a password inside `--url`, so it does not appear in your own shell's process listing either. The server binds to `localhost` unless `HOST` is set. Ctrl-C stops the server (exit code 130); during the `--prod` build it stops the build and prints `interrupted`.

## Connecting to a hosted database

verdant only reads, but a production database deserves a dedicated read-only role and a verified TLS connection. Example for AWS RDS or Aurora:

1. Create the role (as an admin user):

   ```sql
   CREATE ROLE verdant_ro LOGIN PASSWORD '...';
   ALTER ROLE verdant_ro SET default_transaction_read_only = on;
   GRANT CONNECT ON DATABASE app TO verdant_ro;
   GRANT USAGE ON SCHEMA public TO verdant_ro;
   GRANT SELECT ON ALL TABLES IN SCHEMA public TO verdant_ro;  -- optional, see below
   -- PostgreSQL 14 and older let every role create objects in schema public:
   REVOKE CREATE ON SCHEMA public FROM PUBLIC;
   ```

   verdant reads only the system catalogs (`pg_class`, `pg_attribute`, `pg_constraint`, …), which any role that can connect may read, so table `SELECT` is not needed for the diagram itself. Granting it is optional; statistics features may need it in future. Table sizes use `pg_total_relation_size`, which PUBLIC may execute by default.

2. Download the CA bundle: `curl -o ~/global-bundle.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem`.

3. Store the password in `~/.pgpass` (mode `0600`; verdant, like libpq, ignores the file if group or others can read it):

   ```
   mydb.abc123.us-east-1.rds.amazonaws.com:5432:app:verdant_ro:the-password
   ```

4. Check the connection, then extract:

   ```
   verdant check   --host mydb.abc123.us-east-1.rds.amazonaws.com --dbname app --user verdant_ro \
                   --sslrootcert ~/global-bundle.pem --sslmode verify-full
   verdant extract --host mydb.abc123.us-east-1.rds.amazonaws.com --dbname app --user verdant_ro \
                   --sslrootcert ~/global-bundle.pem --sslmode verify-full -o schema.json
   ```

   Connect with the RDS endpoint host name: `verify-full` checks that the certificate names the host, so an IP address or a DNS alias fails (use `--sslmode verify-ca` for those, which checks the CA chain only).

`verdant check` connects exactly as `extract` does and prints the server version, database, current user, whether the role is a superuser or holds any write privilege (with a warning if so), whether the session and the role default are read-only, whether the server is a replica, the TLS protocol and whether the certificate (and host name) was verified, the session limits, and which catalog reads the role is denied. It exits 0 when the connection works and never prints the password.

**Connection settings.** Each setting comes from the flag, else the connection string (`--url` or `DATABASE_URL`), else the libpq variables `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, `PGSSLMODE`, `PGSSLROOTCERT`, `PGCONNECT_TIMEOUT`, `PGAPPNAME`, else the default. Connection strings may be `postgres://` / `postgresql://` URLs (with `sslmode`, `sslrootcert`, `connect_timeout`, `application_name`, `host`, `dbname`, `user`, `password` query parameters), JDBC URLs (`jdbc:postgresql://host:port/db?user=…&ssl=true&sslmode=…`; `ssl=true` means `require`), or libpq keyword strings (`host=… port=… dbname='my db' sslmode=verify-full`). Unsupported parameters are ignored with a notice that names them. Note that pgJDBC itself treats `ssl=true` as `verify-full`, while verdant maps `ssl=true` to `require` unless `sslmode` is given; add `sslmode=verify-full&sslrootcert=…` to verify the server. In URLs, percent-encode `/`, `?`, `#` and `@` in a password (`%2F`, `%3F`, `%23`, `%40`); verdant rejects a URL whose password appears to contain them unencoded rather than guess where it ends. Any password that contains `?`, `/`, `#` or `@`, or other URL-special characters such as `:`, `%` or spaces, must be percent-encoded in a URL (`encodeURIComponent` does it): verdant cannot detect every unencoded case. A password that starts with `?` or `/` is affected too, because the URL parser reads that character as the start of the query or the path. `PGPASSWORD` or `.pgpass` avoid the question entirely. JDBC URLs take the user and password as query parameters only.

**Password.** From `PGPASSWORD`, `~/.pgpass` (or `PGPASSFILE`, matched by host, port, database and user as libpq does), the connection string, `--password-prompt` (asks on the terminal without echo) or `--password-stdin` (reads the first line of stdin, for example `pass show db/ro | verdant extract … --password-stdin`). The password is never printed, logged, or written into documents or error messages.

**TLS.** `--sslmode` defaults to `prefer` for `localhost`, `127.0.0.1`, `::1` and Unix sockets; for any other host to `verify-full` when `--sslrootcert` is given, otherwise to `require` (encrypted but unverified), with a notice recommending `--sslrootcert` and `--sslmode verify-full`. `verify-ca` and `verify-full` without `--sslrootcert` verify against Node's default trust store; `--sslrootcert system` does the same explicitly. A missing or unreadable CA file is an error before connecting.

**Session limits.** Every query runs inside a read-only transaction with `statement_timeout` (`--statement-timeout`, default 60 s), `lock_timeout = 5s` and `idle_in_transaction_session_timeout = 60s`, on one connection named `verdant` in `pg_stat_activity`. `--connect-timeout` (default 10 s) bounds the connection attempt. verdant does not wait on tables that another session holds or awaits an `ACCESS EXCLUSIVE` lock on (a migration, `VACUUM FULL`): their column defaults, constraint definitions, indexes, partition bounds and sizes are skipped, with a warning.

**Limited roles.** Tables and columns are required. If the role cannot read anything else (constraints, indexes, types, sequences, inheritance, view dependencies, sizes), extraction continues without it and records a `catalog_query_denied` warning naming what is missing; `verdant analyze` and the explorer's report list the warnings.

**Errors** carry a hint for the common causes: failed authentication, `no pg_hba.conf entry` (the server requires SSL or your IP isn't allowed), an unverifiable certificate (check `--sslrootcert`), a certificate that does not name the host, timeouts (network, VPN, security group), a missing `CONNECT` privilege, and lock or statement timeouts.

## Fixtures

`packages/core/fixtures/` holds public schemas only. `fixtures/local/` is gitignored for private dumps.

## Development

```
pnpm lint
pnpm typecheck
pnpm test
```

The core test suites that exercise live extraction start PostgreSQL containers, so Docker must be running.

## Licence

MIT. See `LICENSE`. The Pagila fixture is derived from [pagila](https://github.com/devrimgunduz/pagila) under its BSD licence.
