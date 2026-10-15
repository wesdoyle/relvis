# flowerd

flowerd turns a PostgreSQL schema into an interactive ERD explorer. See docs/superpowers/specs.

This repository currently contains the schema extraction and analysis core and the `flowerd extract` and `flowerd analyze` commands. The explorer UI (`build`, `serve`) is not included yet.

## Install

Requires Node 24 and pnpm 10.

```
pnpm install
```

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

## Fixtures

`packages/core/fixtures/` holds public schemas only. `fixtures/local/` is gitignored for private dumps.

## Development

```
pnpm lint
pnpm typecheck
pnpm test
```

The core test suites that exercise live extraction start PostgreSQL containers, so Docker must be running.
