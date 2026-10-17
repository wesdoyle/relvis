# Status

Last updated: 2026-10-17. All work is on branch `feat/v0`; `main` holds only the first spec, the first plans and the ignore rules.

## Done

| Stage | Spec / plan | State |
|---|---|---|
| Core and CLI (extract, analyze, dump and live) | `2026-10-15-flowerd-design.md`, plan `2026-10-15-flowerd-core-cli.md` | Done, final review clean |
| Explorer foundation (map, focus, rail, inspector) | plan `2026-10-15-flowerd-explorer-foundation.md` | Done, final review clean |
| Explorer interaction and delivery (palette, paths, notes, static build, keyboard, budgets) | plan `2026-10-15-flowerd-explorer-interaction.md` | Done, final review and fix wave clean |
| Hosted read-only connections (TLS, read-only roles, `flowerd check`, credential masking) | in the base spec §6.1/§13 | Done, two fix rounds, re-review clean |
| Cleanup lens (usage stats, findings engine, `flowerd findings`, lens UI, findings panel) | `2026-10-16-flowerd-cleanup-lens-design.md`, plan `2026-10-16-flowerd-cleanup-lens.md` | All 11 tasks done and reviewed; final review says "ready with fixes" (open items below) |

Unit test counts at the last full run: core 298, explorer 412 (+3 gated ELK tests), cli 67. The e2e suite has 27 tests (journeys and budgets).

## Open: must fix before merging `feat/v0`

These come from the cleanup lens final review. Each is small and local.

1. **`flowerd extract --no-stats` does nothing.** In `packages/cli/src/commands/extract.ts`, citty reads `--no-stats` as `stats=false`, so `args['no-stats']` is always false. Define a `stats` boolean arg with default `true`, use `args.stats !== false`, and add a test that runs `extract --no-stats` with no other stats flags. Fix the dump-mode notice condition the same way.
2. **Replica stats produce false `unused-table` evidence.** In `packages/core/src/findings/cleanup.ts`, a hot standby does not count replayed writes, so every table not read on the standby is reported as unused with a false "0 rows inserted, updated or deleted" line, and `write-only-table` can never fire. On `inRecovery`, do not state write counts as evidence; attach the "writes are not counted on replicas" note and use low confidence for the write half (or report "no reads on this replica" only). Make the pagila fixture's replica stats realistic (all write counters and `liveRows` 0). Extend the replica Docker test to assert findings, not only `inRecovery`.
3. **`empty-table` flags populated tables after a stats reset.** `pg_stat_reset()` zeroes `n_live_tup`, and tables that are only read stay at 0. Require the catalog `rowEstimate` (reltuples) to agree, using the partitions' estimates for a partitioned root. Add a Docker test: insert, analyze, reset, read only, extract, assert no `empty-table`.
4. **`flowerd serve` never collects usage stats.** `apps/explorer/server/api/schema.get.ts` still calls `extractLive` without stats, so the live explorer's Cleanup lens is structure-only. Use `extractLiveWithStats` and pass `stats` to `buildDocumentFromCatalog`, with a server test.

A fifth item, private-schema identifiers in a test, was fixed by rewriting history before the first push.

## Open: can wait

- A table with reads and writes but one large unused index is ghosted as a cleanup candidate. Consider ghosting only on table- or view-level findings (`apps/explorer/app/utils/cleanupLens.ts`).
- `FindingRuleSchema` is a closed enum, so a document from a later version with a new rule fails to parse. Accept unknown rules and fall back to the raw name.
- The coverage banner does not mention denied stats parts (for example, index sizes not readable). Denying only `pg_postmaster_start_time()` drops all stats, because the context query fails as a whole.
- Spec §5.2 says dump documents are hatched, but the implementation hatches only tables missing from a stats-bearing document, and the banner explains dump mode. Amend the spec sentence.
- The text findings format pads subject ids to 48 characters, so long index ids misalign the columns.
- At a 390 px viewport with both side panels open, the map is pushed off screen. Collapse the side panels by default under about 700 px.
- The lens switcher handles Left and Right but not Up and Down (ARIA radiogroup).
- Smaller test gaps: replica fixture containers can leak if a run is killed (add labels and a reaper); bare CR escaping untested; a weak hub assertion in the synthetic stats test.

## Performance budgets

Budgets on `synthetic-500`: map first paint under 1,000 ms (cold, median of 5), depth-2 focus layout under 300 ms, no long tasks while panning or switching lenses.

They were met with headroom earlier (first paint about 540 ms, depth-2 layout 60–130 ms). The last runs missed the first-paint budget at 1.2–1.6 s. An investigation showed this was the machine, not the code: run order decided the result, and per-load CPU time was identical between an older passing commit and the current head. The machine was on battery with swap nearly full and a VM taking up to 170% CPU. Re-run `pnpm --filter @flowerd/explorer e2e:build && pnpm --filter @flowerd/explorer e2e` on mains power after a reboot before trusting either result. A useful follow-up is to have the first-paint test do a warm-up load or report per-thread CPU time.

## Next stages (specified, not built)

From the cleanup lens spec §8:

- **Integrity:** implied foreign keys, foreign-key columns without an index, tables without a primary key, nullable foreign keys that are never null, mismatched types across implied relationships.
- **Modelling:** polymorphic associations, EAV tables, wide tables, inconsistent id types, JSON-heavy tables.
- **Baseline comparison:** `flowerd extract --baseline previous.json` to measure activity between two extractions instead of relying on counter resets.

Each should get its own spec and plan, reusing the findings engine, lens switcher and findings panel.
