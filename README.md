# verdant

Entity–relationship diagrams for PostgreSQL databases. verdant extracts a schema from a live database (read-only) or a `pg_dump --schema-only` file, analyses it, and renders it in an interactive explorer.

| Light | Dark |
|---|---|
| ![Pagila map, light theme](docs/images/pagila-map-light.png) | ![Pagila map, dark theme](docs/images/pagila-map-dark.png) |

## Quick start

Requires Node 24 and pnpm 10.

```
pnpm install
node packages/cli/bin/verdant.mjs extract --dump packages/core/fixtures/pagila-schema.sql -o schema.json
node packages/cli/bin/verdant.mjs build --schema schema.json -o dist
```

`verdant --help` lists the commands: `extract`, `analyze`, `findings`, `check`, `build`, `serve`, `context`, `mcp`.

## Development

```
pnpm lint
pnpm typecheck
pnpm test
```

Suites that exercise live extraction start throwaway PostgreSQL containers, so Docker must be running.

## Licence

MIT. See `LICENSE`. The Pagila fixture is derived from [pagila](https://github.com/devrimgunduz/pagila) under its BSD licence.
