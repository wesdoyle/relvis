# Status

Last updated: 2026-10-17. The v0 branch is merged; `main` holds all of the work below.

The project was renamed from its working name to `verdant` on 2026-10-17: package names (`verdant`, `@verdant/core`, `@verdant/explorer`), the CLI binary, environment variables (`VERDANT_*`), the `.verdant-build` marker, the `verdant:` browser-storage prefix and the spec and plan file names all changed together. Personal state saved under the old storage prefix is not migrated. The GitHub repository was renamed at the same time.

## Done

| Stage | Spec / plan | State |
|---|---|---|
| Core and CLI (extract, analyze, dump and live) | `2026-10-15-verdant-design.md`, plan `2026-10-15-verdant-core-cli.md` | Done, final review clean |
| Explorer foundation (map, focus, rail, inspector) | plan `2026-10-15-verdant-explorer-foundation.md` | Done, final review clean |
| Explorer interaction and delivery (palette, paths, notes, static build, keyboard, budgets) | plan `2026-10-15-verdant-explorer-interaction.md` | Done, final review and fix wave clean |
| Hosted read-only connections (TLS, read-only roles, `verdant check`, credential masking) | in the base spec §6.1/§13 | Done, two fix rounds, re-review clean |
| Cleanup lens (usage stats, findings engine, `verdant findings`, lens UI, findings panel) | `2026-10-16-verdant-cleanup-lens-design.md`, plan `2026-10-16-verdant-cleanup-lens.md` | All 11 tasks done and reviewed; the four must-fix items from the final review are fixed (below) |

Unit test counts at the last full run: core 304, explorer 414 (+3 gated ELK tests), cli 69. The e2e suite has 27 tests (journeys and budgets).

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

## Performance budgets

Budgets on `synthetic-500`: map first paint under 1,000 ms (cold, median of 5), depth-2 focus layout under 300 ms, no long tasks while panning or switching lenses.

They were met with headroom earlier (first paint about 540 ms, depth-2 layout 60–130 ms). Runs during the cleanup lens final review missed the first-paint budget at 1.2–1.6 s; the run after the final-review fixes met every budget (first paint median 548 ms, depth-2 layout 74–130 ms). An investigation showed this was the machine, not the code: run order decided the result, and per-load CPU time was identical between an older passing commit and the current head. The machine was on battery with swap nearly full and a VM taking up to 170% CPU. Re-run `pnpm --filter @verdant/explorer e2e:build && pnpm --filter @verdant/explorer e2e` on mains power after a reboot before trusting either result. A useful follow-up is to have the first-paint test do a warm-up load or report per-thread CPU time.

## Next stages (specified, not built)

**Agent context** (`2026-11-04-verdant-agent-context-design.md`, approved): a pure core query module (overview, focus, path, search, findings) with budgeted, deterministic, provenance-carrying answers from the extracted document, exposed as `verdant context` and a `verdant mcp` stdio server, each answer linking to the same explorer view. Needs a plan.

From the cleanup lens spec §8:

- **Integrity:** implied foreign keys, foreign-key columns without an index, tables without a primary key, nullable foreign keys that are never null, mismatched types across implied relationships.
- **Modelling:** polymorphic associations, EAV tables, wide tables, inconsistent id types, JSON-heavy tables.
- **Baseline comparison:** `verdant extract --baseline previous.json` to measure activity between two extractions instead of relying on counter resets.

Each should get its own spec and plan, reusing the findings engine, lens switcher and findings panel.
