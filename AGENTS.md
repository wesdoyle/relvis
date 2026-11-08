# Agent guide

This file orients a coding agent (or a new engineer) picking up work in this repository. Read it first, then `docs/STATUS.md` for where the work stands and what is open.

## What this is

verdant draws entity–relationship diagrams for PostgreSQL databases, aimed at engineers onboarding onto large schemas. It extracts a schema (from a live database with a read-only role, or from a `pg_dump --schema-only` file), analyses it (clusters, hubs, partitions, findings), and renders it in an explorer that works as a static site (from `file://`, a host root or a subpath) or as a live local server.

The project, the GitHub repository, the packages, the CLI binary and the docs are all named `verdant`.

## Layout

| Path | What it holds |
|---|---|
| `packages/core` | Extraction (live via postgres.js, dump via a SQL walker), the document model (zod), analysis (clusters, hubs, partition roots), the cleanup findings engine, Markdown/text formatters. Two entries: `@verdant/core` (Node) and `@verdant/core/browser` (browser-safe subset). |
| `packages/core/src/context` | Budgeted, deterministic answers for agents (overview, focus, path, search, findings); pure; shared by the CLI and the MCP server. |
| `packages/cli` | The `verdant` CLI (citty): `extract`, `analyze`, `findings`, `check`, `build`, `serve`, `context`, `mcp`. Entry `packages/cli/bin/verdant.mjs` runs TypeScript from source through tsx. The MCP SDK dependency lives here only. |
| `apps/explorer` | Nuxt 4 app. Custom SVG rendering; ELK layout in a web worker; map-then-focus navigation; URL-held view state; per-browser personal state (notes, hidden tables, dismissed findings). |
| `packages/core/fixtures` | Committed public fixtures only: `tiny`, `pagila`, `synthetic-500` (deterministic, seeded). |
| `docs/superpowers/specs` | Design specs. They are the binding requirements. |
| `docs/superpowers/plans` | Implementation plans, one per spec stage, written as task lists. |
| `docs/STATUS.md` | Current state, open findings, next steps. Keep it current when you finish work. |

## Commands

Node 24+ and pnpm 10.

```
pnpm install
pnpm lint
pnpm typecheck
pnpm test                                   # core, cli, explorer unit suites
VERDANT_ELK_TESTS=1 pnpm --filter @verdant/explorer test   # adds the gated real-ELK tests
pnpm --filter @verdant/explorer e2e:build   # builds static fixture sites for Playwright
pnpm --filter @verdant/explorer e2e         # journeys and performance budgets
pnpm --filter @verdant/core fixtures        # regenerate committed fixtures (byte-identical on rerun)
node packages/cli/bin/verdant.mjs --help
node packages/cli/bin/verdant.mjs context overview --schema packages/core/fixtures/pagila.json
node packages/cli/bin/verdant.mjs mcp --schema packages/core/fixtures/pagila.json
```

Core and CLI suites that test live extraction start throwaway PostgreSQL containers, so Docker must be running. They include a TLS server, a read-only role and a primary with a streaming standby.

## Invariants

Breaking one of these is a bug even when tests pass.

- **No private schemas in the repository.** Only `tiny`, `pagila` and `synthetic` names may appear in code, tests, fixtures, docs and images. Private dumps go in `fixtures/local/` (gitignored). Grep for real table names before committing.
- **Tests never connect to a hosted or remote database.** Use the Docker helpers in `packages/core/test/helpers/docker-pg.ts`. Containers and volumes must be removed afterwards; check `docker volume ls -q | wc -l` before and after a change to the helpers.
- **Credentials never leak.** There is no `--password <value>` flag. Passwords come from `PGPASSWORD`, `~/.pgpass`, the URL, `--password-prompt` or `--password-stdin`. Errors go through `maskCredentials`; an error that contains the password is withheld entirely. Documents contain the database name only, never host, user or URL.
- **Explorer client code imports only from `@verdant/core/browser`.** That entry must stay free of Node modules.
- **Lenses never change layout.** Lens or findings data must not reach ELK inputs, focus layout cache keys or the map scene cache key. Box sizes are identical under every lens; tests assert this.
- **Bump `MAP_LAYOUT_REVISION`** (`apps/explorer/app/utils/mapSceneCache.ts`) whenever the inputs or algorithm of the map layout change, or stale cached scenes survive in `sessionStorage`.
- **`stats` is excluded from the document fingerprint**, so personal state (keyed by fingerprint and database name) survives re-extraction.
- **`verdant build` writes the schema only into the `-o` directory**, guarded by a `.verdant-build` marker; it never writes into the installed explorer package.
- **Committed fixtures are deterministic.** Regenerating twice must produce identical bytes.
- **Context answers are deterministic and never exceed their untruncated size.** Every list in `packages/core/src/context` is sorted; the budget engine truncates whole items only and undoes a step that would not shorten the answer; snapshot and sweep tests in `context-snapshots.test.ts` pin this.
- **The MCP server writes nothing to stdout except protocol frames.** Notices go to stderr.

## Key design decisions

These are recorded in the specs; do not reverse them without a spec change.

- Views are hidden by default. The explorer opens on a map of clusters, and focusing a table opens a laid-out neighbourhood (depth 1–3).
- Partitions fold to their root (shared core `partitionRoots`); stats are summed onto the root.
- Clusters come from Louvain community detection at resolution 0.5 and are named after their hub table; same-schema name collisions get a distinguishing suffix.
- Findings carry severity, confidence and dated evidence lines. `unused-table` and `write-only-table` are mutually exclusive. Confidence reflects the counter window, whether the stats came from a replica, and the server version.
- The focus view opens fitted to the focus table and its direct neighbours when that fits at 60% zoom or more, otherwise at 85% centred on the focus table.

## How work has been done

Each stage went through spec, then plan, then subagent-driven execution. Each plan task got an implementer, a task review (spec compliance and quality), fix rounds, and a final whole-plan review. The per-plan progress ledgers lived in `.superpowers/` (gitignored, not in the repository). Their conclusions are summarised in `docs/STATUS.md`.

To continue in the same style, write or extend a spec in `docs/superpowers/specs/` and get it approved. Then write a plan in `docs/superpowers/plans/` and execute it task by task with review after each task.

## Conventions

- Commit messages and comments are plain technical language and say what the code does. Comments explain why, never which task or plan step added something.
- No machine-specific absolute paths in committed files.
- Test-first where practical: run the failing test before the fix.
- Keep `apps/explorer/app/pages/index.vue` thin. Page logic lives in composables (`useFocusRestore`, `useStartupOffers`, `useChips`, `useFindingsTab`, …).
- New colour tokens go in every theme block in `main.css` (light, dark media query, explicit dark). Text-on-fill pairs are added to the contrast test at 4.5:1.
