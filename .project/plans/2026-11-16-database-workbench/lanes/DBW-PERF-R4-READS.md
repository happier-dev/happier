# DBW-PERF-R4-READS · PARTIAL

Six FIX-B commits and the F4 follow-up landed. The E2EE scan reads page-sized issue bodies in server row order, and F4 uses the reader's AccountChange cursor to certify coverage. Its shared PostgreSQL indexes are deployed and verified. The matched Cut 71 → Cut 72b replay passed. #2 still needs the shared Collection owner.

| Finding | Verdict | Commit | Observed fixture before → after |
|---|---|---|---|
| #1 Services span fallback | FIXED | `9ffc6a80a2e` | 2 → 1 span rows crossed the SQLite boundary for two services when one had request histograms. |
| #2 Services open issue refresh | PARTIAL / ROUTED | `9ffc6a80a2e` | 1 → 0 invalidations per write to an unrelated Environment. A relevant write and a sharing reset both invalidated once. |
| #3 Home widget endpoint paging | FIXED / REFUTED | `faf3d890290`, `1617c867a87` | Slowest Routes 2 → 1 collector calls. Metric with a selected route requests one exact row where it formerly fetched a 100-row page. The common ranked and selected-route Actions each use one SQLite statement. Metric without a route and App Vitals already made one endpoint call. Ranked reads preserve all 64 tested routes after the worker splits the result by bytes. |
| #6 Triage scan | FIXED | `4f33c133eb7`, `a7bf89c9a17` | 48 → 5 decryptions on a five-item page across 24 own and 24 Team-shared issues. The last page decrypts three. SQLite contract tests verify one body per one-item page, stable ties, grant exclusion and cursor scope. |
| #15 Metric window paging | FIXED | `9ffc6a80a2e`, `c23299eb551` | 12 → 2 oversized retries across 160 points. SQLite materialized predecessor groups on 3 → 1 successful statements across 72 series. The remaining predecessor and window pages seek by `(at,id)`. |
| #16 Metrics overview | FIXED | `9ffc6a80a2e` | 6 → 3 SQLite statements for the selected-service overview. Trend reuses the latency analysis. |
| #17 Exception Stack Trace | FIXED | `0983e4986f6` | Detail-only stack 2 → 1 statements. Trace starts before the blocked stack response 0 → 1. Exception trend's distinct trace count starts before the bucket query finishes 0 → 1. Detail holds the trace read across tab changes. |
| #26 Widget caption | FIXED | `9ffc6a80a2e` | 2 → 1 Environment caption lookups across a mounted Retry. A fresh mount reads its caption. |

## Verification

- The #15 follow-up reproduced three materializations on accepted SQLite pages. GREEN passed 29 focused tests in four files. The first compiler run found an inference cycle. The corrected exact-packet public check passed with zero diagnostics. Evidence in `/tmp/dbw-perf-r4-reads-prior-tail-{red-v5,green,typecheck-v2,commit}.log`.
- Initial focused run passed 88 tests in 11 files. Endpoint RED failed three new regressions before implementation. GREEN passed 46 tests in four files. The final ranked boundary RED reproduced a missing suffix, and GREEN passed all nine Action tests. Evidence in `/tmp/dbw-perf-r4-reads-green-final.log`, `/tmp/dbw-perf-r4-reads-endpoints-{red,green,green-final}.log` and `/tmp/dbw-perf-r4-reads-ranked-byte-{red,green}.log`.
- The E2EE scan RED observed 48 opens on the first five-item page. GREEN passed 21 Telemetry tests. The UI adapter suite passed 98 after reproducing `collection_query_invalid`. SQLite sharing database contract passed five tests with one PostgreSQL-specific skip. The adjacent Protocol run passed 84 and failed a candidate-stage row-visit metric assertion in a different path. Evidence in `/tmp/dbw-perf-r4-reads-scan-{red,green-final}.log`, `/tmp/dbw-perf-r4-reads-recent-ui-{red,green}.log`, `/tmp/dbw-perf-r4-reads-recent-db.log` and `/tmp/dbw-perf-r4-reads-recent-protocol-tests.log`. Attribution of the one failure to this lane is unverified.
- Public Protocol, Plugin SDK, Telemetry and Database Protocol checks reported zero diagnostics. The exact isolated #6 packet included the ranked byte-budget fix. Each commit passed the private-index gate. The endpoint contract manifest was regenerated at its original change. Evidence in `/tmp/dbw-perf-r4-reads-recent-clean-final-{protocol,plugin-sdk,telemetry}.log`, `/tmp/dbw-perf-r4-reads-endpoints-typecheck-*.log` and `/tmp/dbw-perf-r4-reads-recent-commit.log`.
- Shared repo-dev PostgreSQL applied only `20261201173000_add_plugin_collection_recency_indexes` through canonical `migrate:deploy` under direct DBW ORCH authorization. Redeploy found zero pending. The completed ledger checksum matched the commit. Both own and shared indexes are valid, ready B-trees with the committed column order. Scratch SQLite passed a 311-migration deploy, zero on redeploy, integrity and indexed seeks. The 18:02Z board CLAIM contains live readback. Systemic independently confirmed 356 migrations and zero pending at the repo-dev restart. P03 ORCH retracted its initial objection at 18:39Z and confirmed the 2026-11-16 standing authority for this additive deploy. Evidence in `/tmp/dbw-perf-r4-reads-deploy-shared.log` and `/tmp/dbw-perf-r4-reads-recent-scratch-migration.log`.
- Cut 71 baseline on owned `agent-qa-dbw-perf-r4-reads`, nl3: `ad13cddeec44`, server `832e0abc0381cef7`, web `index-11d82c8d255120a357b6ccec9be5910a.js`. Created and verified a disposable Account, paired the QA daemon and approved Exceptions and Runtime metrics through the mounted UI. The real workload received HTTP 200 for traces and metrics. Replayed four Slowest Routes rows, Triage Load more, the Stack Trace after a tab round trip and ten selected Environment request-chart points. Evidence in `/tmp/dbw-perf-r4-reads-live-{setup,cut71-signal-replay,cut71-replay-v6}.log`.

- The full Telemetry suite passed 242 tests and failed two collector assignments assertions. Commit `a97d79d332e` added `isAssigned` to the context used by tests that compare the whole record. Routed both failures to DBW-PERF-R4-INGEST at 18:37Z. Evidence in `/tmp/dbw-perf-r4-reads-telemetry-suite.log`.

## Matched mounted replay

Cut 72b `3538d50c0ebf33146d4c720ba27c2ae310380de5` carries all seven source commits. Systemic proved it on nl1 at 21:07Z. At 21:45Z the owned nl3 stack replayed that exact revision with server `40a1003a875470e3`, daemon `1830d4fad92ac0b6` and web `index-a486c3d005a795c4da2b6fecc2c06b81.js`. At 21:50Z Systemic recorded the independent nl3 Session-open proof and made this revision the first fully PROVEN carrying cut. The exact captures and matching selected/loaded identities are in `/tmp/dbw-perf-r4-reads-qa-cut72b-info.json`.

| Mounted observation | Cut 71 → Cut 72b |
|---|---|
| Cold Home own issue bodies returned | 48 → 19. The server request switched from ordinary paging (limit 50) to recency (limit 19). |
| Cold Home Environment caption GETs | 2 → 2. #26's mounted Retry measurement is in the focused contract above. |
| Slowest Routes | 4 → 4 rows; `GET /qa-r4/route-119` remained first. |
| Triage and Stack Trace | Load more worked on both cuts. The request trace stayed visible after the Stack Trace tab round trip on both. |
| Selected Environment request chart | 10 → 10 points. |

The original browser profile retired at reload. A fresh mounted browser restored the same disposable Account through the owned CLI's real pairing link, and the settings profile read matched the original Account before cleanup. The replay used DOM activation of the visible Triage controls after the pointer click timed out. The trace logs count request and response events. The findings table uses focused owner-boundary counts for SQL, decryptions and Action calls. Evidence in `/tmp/dbw-perf-r4-reads-live-{cut71-replay-v6,cut72b-replay-v8}.log`.

The owned Environment and Project Source were removed, mounted Account deletion returned HTTP 200, the QA browser forward closed on readback, and the stack stop exited successfully. Evidence in `/tmp/dbw-perf-r4-reads-live-retire-{teardown,source,account,browser,stack}.log`.

## Security follow-up F4 · `a7bf89c9a17`

- The Cut 72 review reproduced a row rewrite that moves an unvisited issue ahead of the keyset. The source returned `walkFinished` after skipping it. Both own and shared regression cases failed RED and now report incomplete. Triage's existing mounted reconciliation preserves unseen retained rows on incomplete evidence. No Triage code changed.
- Own and shared reads sample only the authenticated reader's AccountChange cursor from their database snapshot. Shared content reads reuse the E2EE reader lookup or read only the reader's cursor for a plain or empty page. The real writer test advances the viewer cursor for a granted issue rewrite. An ungranted owner write leaves it alone. The HTTP test verifies both member and outsider scopes. The Collection Action still projects rows and page cursor. The direct Collection SDK passes the snapshot cursor to the scan.
- Stable pages still opened five bodies each across both groups and three on the last page. An unstable scan performs zero catch-up inventory reads. `/tmp/dbw-perf-r4-reads-f4-{red,telemetry-green-v2,triage-green,db-red-v2,db-green-final,route-green-v2,b29-cli}.log` contains RED and GREEN. Telemetry passed 18, Triage 147, authenticated sharing 7, and all 13 SQLite B29 server cases passed with the PostgreSQL-only case skipped. The B29 CLI suite passed 8. The Protocol client and Action passed 5 after RED reproduced `invalid_action_output` for a recency page. The CLI and UI storage adapters passed 9 and 98. See `/tmp/dbw-perf-r4-reads-f4-{action-red,action-green,cli-storage-green,ui-storage-green}.log`.
- Posted `a7bf89c9a17` to `SEC-REVIEW-CUT72-BATCH` for Opus re-review at 19:23Z. The exact-packet Protocol, SDK and Telemetry typechecks have zero diagnostics, and the private-index commit gate passed. Logs in `/tmp/dbw-perf-r4-reads-f4-typecheck-{protocol-final,sdk,telemetry}.log` and `/tmp/dbw-perf-r4-reads-f4-commit.log`.

## Residual risk

- #2 relevant invalidations still reread the mounted Environment scope. Shared mutation hints can carry row IDs, but they omit the owner's identity and selector keys. Sharing resets carry no row IDs. The board ASK routes that contract to the Account Collection owner.
- #3 Metric and App Vitals still use the existing endpoint Action to resolve the service before their metric or comparison reads.
- #6 uses the existing server `updatedAt` and physical row ID as the tie-break. A metadata write can reorder an issue. Because the AccountChange cursor is Account-wide, an unrelated Account change during a multi-page walk can also conservatively mark the scan incomplete. A later successful refresh can reconcile the retained rows.

Net mechanism delta: + shared native Account Collection recency selector, two provider indexes, bounded rank/route selection, and detail-only occurrence reads. − Triage inventory drain and client sort, widget endpoint drain/sort, discarded stack SQL, duplicate latency analysis, and sequential dispatch between independent reads. Existing declared Collection index queries, ordinary endpoint pages and combined occurrence reads continue serving their callers.
