# verdant

Entity–relationship diagrams for PostgreSQL databases. verdant extracts a schema from a live database (read-only) or a `pg_dump --schema-only` file, analyses it, and renders it in an interactive explorer.

![Join path from customer to film: the chosen route is highlighted on the canvas and listed with its join columns](docs/images/path-customer-film.png)

## Quick start

Requires Node 24 and pnpm 10.

```
pnpm install
node packages/cli/bin/verdant.mjs extract --dump packages/core/fixtures/pagila-schema.sql -o schema.json
node packages/cli/bin/verdant.mjs build --schema schema.json -o dist
```

`verdant --help` lists the commands: `extract`, `analyze`, `findings`, `check`, `build`, `serve`, `context`, `mcp`.

## Explorer

Focus a table to see its neighbourhood in crow's-foot notation, with columns, keys, indexes and references in the inspector. Hovering a table highlights its relationships.

![Focus on film with the inspector open; the pointer on inventory highlights the film-to-inventory relationship](docs/images/focus-film-inspector.png)

The cleanup lens marks unused tables and indexes from the server's usage statistics, and the findings panel lists them with severity and confidence.

![Focus on customer at depth 2 under the cleanup lens, with the findings panel open and the pointer on rental](docs/images/focus-customer-findings.png)

Search tables, columns and types from the command palette (⌘K / Ctrl-K).

![The command palette searching for film](docs/images/palette.png)

## Development

```
pnpm lint
pnpm typecheck
pnpm test
```

Suites that exercise live extraction start throwaway PostgreSQL containers, so Docker must be running.

## Licence

MIT. See `LICENSE`. The Pagila fixture is derived from [pagila](https://github.com/devrimgunduz/pagila) under its BSD licence.
