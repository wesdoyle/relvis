# flowerd

flowerd turns a PostgreSQL schema into an interactive ERD explorer. See docs/superpowers/specs.

The repository holds the schema extraction and analysis core (`packages/core`), the `flowerd` command (`packages/cli`) and the explorer UI (`apps/explorer`).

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
flowerd extract (--url postgres://... | --dump schema.sql) [-o schema.json]
                [--include-schema s]... [--exclude-schema s]... [--audit-pattern regex]...
                [--hub-threshold 8] [--name db]
flowerd build   --schema schema.json [-o dist]
flowerd serve   [--url postgres://...] [--port 3000] [--prod]
flowerd analyze --schema schema.json
```

From a checkout, run `flowerd` as `node packages/cli/bin/flowerd.mjs` from the repository root. `flowerd <command> --help` lists each command's options. Exit codes: 0 on success; 2 for invalid input (arguments, schema document, refused output directory) and extraction errors; 1 when the explorer build fails; 130 when interrupted with Ctrl-C.

## Extract

Write a schema document (`schema.json`) from a live database or from a `pg_dump --schema-only` file:

```
node packages/cli/bin/flowerd.mjs extract --url postgres://... -o schema.json
node packages/cli/bin/flowerd.mjs extract --dump packages/core/fixtures/pagila-schema.sql -o schema.json
```

Commands are run from the repository root. Options: `--include-schema`, `--exclude-schema`, `--audit-pattern`, `--hub-threshold`, `--name`. Without `-o` the document is written to stdout. `DATABASE_URL` is used when `--url` is omitted. Errors exit with code 2.

## Analyze

Print clusters, hubs, junction tables, audit relationships and extraction warnings:

```
node packages/cli/bin/flowerd.mjs analyze --schema schema.json
```

## Static site

Build a static explorer for a schema document:

```
node packages/cli/bin/flowerd.mjs build --schema schema.json -o dist/
```

`dist/` holds `index.html`, `schema.json`, `schema.js`, `assets/` and a `.flowerd-build` marker file (`{"tool":"flowerd","version":...}`). Every reference in it is relative, so the folder works when opened directly from disk (`dist/index.html`), hosted at the root of a site, or hosted under any subpath (for example `https://example.com/docs/schema/`). No server or database is needed at runtime. Deep links are query parameters on the page, such as `index.html?view=focus&t=public.film`. The build never writes the document into the explorer package; it goes straight into the output directory.

Before copying, `build` empties `-o` so no stale files from an earlier build remain, and writes the marker straight away, so a build interrupted while copying can simply be run again. It only empties a non-empty directory that contains a valid `.flowerd-build` marker, that is, a previous flowerd build. Any other non-empty directory is refused with exit code 2 and left untouched, even one that already has an `index.html`. After symlinks are resolved, it also refuses the root directory, the home directory, the working directory and its parents, and the explorer package; a symlink to a path that does not exist is refused before the build starts. An invalid schema document exits with code 2 before anything is built. A failed Nuxt build exits with code 1, and Ctrl-C exits with 130. Neither changes `-o`. Concurrent builds that use the same explorer install are not supported: they share its `.nuxt` and `.output` build directories.

Opening from disk (`file://`): browsers block `fetch()` and JavaScript modules on `file://` pages. The build therefore emits the app as one classic script, embeds the document in `schema.js` (`window.__FLOWERD_SCHEMA__`, used instead of fetching `schema.json`), and runs the ELK layout worker from a Blob URL created from code embedded in the app script. Only `flowerd build` output embeds the worker; `serve` and plain `nuxt build` load it as a separate module worker file, so their app code does not carry ELK. Checked in Chromium: the map and focus views use the ELK layout from `file://`, with no grid fallback. If a browser still cannot start the worker, the explorer falls back to a grid layout and says so in a notice. Per-browser state (theme, hidden tables) is stored in `localStorage`, which browsers may share across all `file://` pages or not persist at all.

## Live mode

Run the explorer against a database:

```
node packages/cli/bin/flowerd.mjs serve --url postgres://user:pass@host/db --port 3000
DATABASE_URL=postgres://... node packages/cli/bin/flowerd.mjs serve --prod
```

`serve` runs `nuxt dev`; `--prod` builds the explorer once and runs the production server (`.output/server/index.mjs`). The explorer reads the schema from `GET /api/schema`. The connection URL is passed to the server process through its environment (`NUXT_DATABASE_URL`), never on a command line; prefer `DATABASE_URL` over `--url` so the password does not appear in your own shell's process listing either. The server binds to `localhost` unless `HOST` is set. Ctrl-C stops the server (exit code 130); during the `--prod` build it stops the build and prints `interrupted`.

## Fixtures

`packages/core/fixtures/` holds public schemas only. `fixtures/local/` is gitignored for private dumps.

## Development

```
pnpm lint
pnpm typecheck
pnpm test
```

The core test suites that exercise live extraction start PostgreSQL containers, so Docker must be running.
