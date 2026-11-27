# Status

Last updated: 2026-11-27. `main` holds every stage in the table below, including the agent context stage (merged 2026-11-08) and the overview findings confidence fix that followed it. The demo database stage is specified and planned on `spec/demo-database` (`2026-11-22-verdant-demo-database-design.md`, plan `2026-11-22-verdant-demo-database.md`) and not yet built.

The repository is licensed under MIT (`LICENSE`). CI (`.github/workflows/ci.yml`) runs lint, typecheck, the unit suites and the explorer e2e suite on every push and pull request.

The project was renamed from its working name to `verdant` on 2026-10-17: package names (`verdant`, `@verdant/core`, `@verdant/explorer`), the CLI binary, environment variables (`VERDANT_*`), the `.verdant-build` marker, the `verdant:` browser-storage prefix and the spec and plan file names all changed together. Personal state saved under the old storage prefix is not migrated. The GitHub repository was renamed at the same time.

## Done

| Stage | Spec / plan | State |
|---|---|---|
| Core and CLI (extract, analyze, dump and live) | `2026-10-15-verdant-design.md`, plan `2026-10-15-verdant-core-cli.md` | Done, final review clean |
| Explorer foundation (map, focus, rail, inspector) | plan `2026-10-15-verdant-explorer-foundation.md` | Done, final review clean |
| Explorer interaction and delivery (palette, paths, notes, static build, keyboard, budgets) | plan `2026-10-15-verdant-explorer-interaction.md` | Done, final review and fix wave clean |
| Hosted read-only connections (TLS, read-only roles, `verdant check`, credential masking) | in the base spec §6.1/§13 | Done, two fix rounds, re-review clean |
| Cleanup lens (usage stats, findings engine, `verdant findings`, lens UI, findings panel) | `2026-10-16-verdant-cleanup-lens-design.md`, plan `2026-10-16-verdant-cleanup-lens.md` | All 11 tasks done and reviewed; the four must-fix items from the final review are fixed (below) |
| Agent context (`verdant context`, `verdant mcp`, core `context/` module, search index moved to core) | `2026-11-04-verdant-agent-context-design.md`, plan `2026-11-04-verdant-agent-context.md` | All 11 tasks done, each with spec and code-quality review; fix rounds recorded in the plan's execution notes |

Unit test counts at the last full run (2026-11-07): core 463, explorer 408 (+3 gated ELK tests), cli 131. The e2e suite has 27 tests (journeys and budgets). The explorer count fell from 414 because the 13 search index tests moved to core with the index while 7 explorer-link tests were added.

Cleanup lens final-review fixes:

- `verdant extract --no-stats` now skips usage statistics (the flag is declared as `stats`, which citty negates), and `--dump --no-stats` alone prints the dump notice.
- On a replica, `unused-table` rests on reads only ("No reads on this replica …" plus the replica line, no write counts); `write-only-table`, `static-table` and the live-row form of `empty-table` are skipped. The pagila fixture's replica stats zero the write and live-row counters as a real standby does.
- `empty-table` requires the planner estimate (`reltuples`) to agree with zero live rows, so a statistics reset no longer makes populated read-only tables look empty.
- `verdant serve` collects usage statistics (`server/utils/liveDocument.ts`); a denied stats query is a warning, not a failed request.

A fifth item, private-schema identifiers in a test, was fixed by rewriting history before the first push.

## Open: can wait

- A table with reads and writes but one large unused index is ghosted as a cleanup candidate. Consider ghosting only on table- or view-level findings (`apps/explorer/app/utils/cleanupLens.ts`).
- `FindingRuleSchema` is a closed enum, so a document from a later version with a new rule fails to parse. Accept unknown rules and fall back to the raw name.
- The coverage banner does not mention denied stats parts (for example, index sizes not readable). Denying only `pg_postmaster_start_time()` drops all stats, because the context query fails as a whole.
- Spec §5.2 says dump documents are hatched, but the implementation hatches only tables missing from a stats-bearing document, and the banner explains dump mode. Amend the spec sentence.
- The text findings format pads subject ids to 48 characters, so long index ids misalign the columns.
- At a 390 px viewport with both side panels open, the map is pushed off screen. Collapse the side panels by default under about 700 px.
- The lens switcher handles Left and Right but not Up and Down (ARIA radiogroup).
- `synthetic-500` no longer shows an `empty-table` finding: its generator sets `liveRows` to 0 for some idle tables while the catalog estimate stays positive, which the rule now rejects. Make the generator coherent if the fixture should demonstrate that rule.
- Smaller test gaps: replica fixture containers can leak if a run is killed (add labels and a reaper); bare CR escaping untested; a weak hub assertion in the synthetic stats test.

Follow-ups from the agent context reviews:

- A partitioned root has importance 0 in analysis while its partitions carry the weight (`analyze/importance.ts`); context ranking folds partitions and so under-ranks heavily referenced partitioned tables.
- Relationship fold-and-dedupe exists three times (`query/neighborhood.ts`, `apps/explorer/app/composables/usePathQuery.ts`, `context/path.ts`) and they disagree on which relationship id survives; consolidate into one helper in `query/` and give `shortestPaths` a relationship-array input.
- `nearest` matches come from fuzzysort, which needs every query character in the target, so a trailing-character typo such as `app.users_` gets no suggestion; consider a fallback that trims non-alphanumerics or shortens the query.
- Two path items with the same table sequence have identical text and differ only in their join lines; consider naming the distinguishing relationship in the item text.
- `Indexes (0)` on a table whose only indexes back its keys could read as "no indexes"; a title such as "Indexes beyond the keys" would say it.
- Default budgets on synthetic-500 are within about 2% for overview (791/800) and search (290/300 for the test's query `note`); any wording growth trips the budget tests, which is intended.
- Found on a live database: the overview findings summary now shows the coverage window and per-rule confidence. Before, a database whose counters covered 22 days showed 204 findings by severity alone, all of them low confidence, which only `verdant findings` said.
- `io.test.ts` relies on a read-only directory denying writes, which does not hold as root; guard with `skipIf(process.getuid?.() === 0)` if CI runs as root.
- The budget engine's no-lengthening rule judges each truncation step alone; several steps that each fail to pay for the first footer line could in principle save a little together.
- `FindingRuleSchema` is still a closed enum (already listed); the context queries will show a new rule by its raw name once it is accepted.
- At depth 1, `focus` lists every relationship among the neighbourhood once, so lines that do not touch the focus table appear under their source table (about 45% of the lines on a hub). Consider listing only focus-touching lines at depth 1, or ordering them first; either is a spec amendment.
- When a cluster has no hub, its `top` lead table (the most important member) can differ from the table the cluster is named after. Consider showing the naming table.
- Exact synthetic-500 strings pinned in `context-path.test.ts` and `context-search-findings.test.ts` will churn whenever the generator changes.
- The MCP tool descriptions repeat the usage and budget text on all five tools (about 350 tokens per `tools/list`). Consider moving it to the server instructions, or keeping it on `overview` only.

## Performance budgets

Budgets on `synthetic-500`: map first paint under 1,000 ms (cold, median of 5), depth-2 focus layout under 300 ms, no long tasks while panning or switching lenses. These are developer-machine budgets. The GitHub runner measured 1.2 s and then 1.8 s median first paint, up to 486 ms depth-2 layout, and 52 ms main-thread tasks while panning on two runs the same day (2026-11-27), so the e2e job sets `VERDANT_PERF_SCALE=3`, which multiplies the time budgets and the 50 ms long-task threshold by three there. Run the suite locally without the variable to check the spec budgets.

They were met with headroom earlier (first paint about 540 ms, depth-2 layout 60–130 ms). Runs during the cleanup lens final review missed the first-paint budget at 1.2–1.6 s; the run after the final-review fixes met every budget (first paint median 548 ms, depth-2 layout 74–130 ms). An investigation showed this was the machine, not the code: run order decided the result, and per-load CPU time was identical between an older passing commit and the current head. The machine was on battery with swap nearly full and a VM taking up to 170% CPU. Re-run `pnpm --filter @verdant/explorer e2e:build && pnpm --filter @verdant/explorer e2e` on mains power after a reboot before trusting either result. A useful follow-up is to have the first-paint test do a warm-up load or report per-thread CPU time.

## Next stages (specified, not built)

From the cleanup lens spec §8:

- **Integrity:** implied foreign keys, foreign-key columns without an index, tables without a primary key, nullable foreign keys that are never null, mismatched types across implied relationships.
- **Modelling:** polymorphic associations, EAV tables, wide tables, inconsistent id types, JSON-heavy tables.
- **Baseline comparison:** `verdant extract --baseline previous.json` to measure activity between two extractions instead of relying on counter resets.

Each should get its own spec and plan, reusing the findings engine, lens switcher and findings panel.
