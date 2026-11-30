# DBW-CUT67-LIVE-1130

**VERIFIED on loaded Cut 67 on nl3.** R045, W9, I2, the SQLite Workbench smoke, and the marked warm Findings journey passed their live checks.

| Row | Verdict | Evidence |
| --- | --- | --- |
| R045 | **VERIFIED on Cut 67** | One signed Session and Machine produced typed `unavailable` with collapsed Details, returned online in Home, recovered automatically, exercised manual Retry during a second outage, and disclosed `.env.local` with zero navigations. The same tab then opened `workbench-selected.sqlite` and returned `file sentinel` from `file_control`. The native guest CLI read the same sentinel. [Session replay](../../../tmp/DBW-CUT67-LIVE-1130/r045-live.log) · [SQLite read](../../../tmp/DBW-CUT67-LIVE-1130/sqlite-smoke.log) · [Native CLI](../../../tmp/DBW-CUT67-LIVE-1130/native-run.log) |
| W9 | **VERIFIED on Cut 67** | Cold reload on `public.finding_probe` displayed its qualified header and retained the direct relation route. Native PostgreSQL recorded exactly one catalog query with schema `public`, exact name `finding_probe`, and limit 2 for the one-row page plus lookahead. [Cold marks](../../../tmp/DBW-CUT67-LIVE-1130/w9-r2.log) · [Native count](../../../tmp/DBW-CUT67-LIVE-1130/w9-count.log) |
| I2 | **VERIFIED on Cut 67** | One Action dispatch, five Home HTTP requests, and zero Automation Event Home requests in each of cold, connected warm and post-invalidation Stats. [Census](#i2-stats-census) |
| SQLite Workbench | **VERIFIED on Cut 67** | Open and Data returned the fixture sentinel, Structure showed the `note` column, and Console Run returned `file sentinel` from `SELECT note FROM file_control`. [Smoke log](../../../tmp/DBW-CUT67-LIVE-1130/sqlite-smoke.log) |
| P03-RESOURCE-FIX | **VERIFIED on Cut 67** | Opened warm Findings, read a statement, confirmed its dismissal, and issued a fresh read. Four Action dispatches, five Machine RPCs total, and two browser Home HTTP requests. [Marked replay](../../../tmp/DBW-CUT67-LIVE-1130/findings-r3.log) |

## Loaded identities

Systemic lifted the HOLD at 14:41 UTC. The preflight recorded 43.68 GB free and 148,074,223 KiB unreserved. The dedicated nl3 stack `agent-qa-dbw-cut67-live-1130` loaded revision `b5c15069ebb4566eb941350138c298f964366961`. The signed browser had one tab and loaded `index-5a888495c94b96912c3bcbb2bd1851f2.js`. Selected and loaded identities matched for server `625e6de57d6c2b9e` and daemon `636cf5a483e64a64`. The retained native guest identity was `f0e694e04629b9ceb3dc38e791735e30bcb030e317762e605189ff2cc3abfbcf`. Home `srv_KmvKQDYC8s2XAvrhZdtiLkKl1yUIXNGB`, Machine `8529143c-69a2-48ea-ac35-19c681625bfa`, Session `cmx3eky0v005ebimc227318xw`. [Preflight](../../../tmp/DBW-CUT67-LIVE-1130/preflight-resumed.log) · [Server and daemon](../../../tmp/DBW-CUT67-LIVE-1130/loaded-signed.json) · [Signed App](../../../tmp/DBW-CUT67-LIVE-1130/signin-live.log) · [Guest](../../../tmp/DBW-CUT67-LIVE-1130/guest-record.log)

## Findings marks for P03-RESOURCE-FIX

- Start wall clock `2026-11-30T15:18:44.108Z`.
- End wall clock `2026-11-30T15:18:45.558Z`.
- Action transport request IDs in order, Findings list `de5c1835-d912-4e6b-8773-1ae6af700d9a`, detail `85747973-346b-4cb5-95e8-8db9c2dbcec1`, dismiss `e1ea76bf-d6bb-431e-be40-2b4454cd7e37`, list again `8e1794c5-2b44-4409-829b-64d81b1d412d`.
- Browser Home HTTP `GET /v1/account/encryption/currentness` and `POST /v1/kv`, both 200. Their responses had no `x-request-id`. [Marks and request IDs](../../../tmp/DBW-CUT67-LIVE-1130/findings-r3.log)

## I2 Stats census

The native guest CLI issued one signed Statements Stats Action per phase through the loaded Cut 67 daemon. Each returned available native PostgreSQL results. The cold phase was the first selected Stats read after the same-cut logging restart. The connected-warm phase reused the running daemon. The last phase followed an actual trigger arm and removal with the retained definition count observed at **0 → 1 → 0**. [Cold and warm Actions](../../../tmp/DBW-CUT67-LIVE-1130/i2-native-first.log) · [Catalog change and final Action](../../../tmp/DBW-CUT67-LIVE-1130/i2-native-invalidation.log)

| Phase | Action dispatches | Home HTTP requests | Automation Event Home requests |
| --- | ---: | ---: | ---: |
| Cold | 1 | 5 | 0 |
| Connected warm | 1 | 5 | 0 |
| After catalog invalidation | 1 | 5 | 0 |

In each Stats window the Home access log recorded two availability-intent reads and three project-row reads, all HTTP 200. The separate catalog-change window recorded 20 stored-definition reads and 24 source-status reports, all HTTP 200. The mutation counts sit outside the three Stats windows. [Cold and warm Home counts](../../../tmp/DBW-CUT67-LIVE-1130/i2-home-cold-warm.jsonl) · [Post-invalidation Home count](../../../tmp/DBW-CUT67-LIVE-1130/i2-home-post.jsonl) · [Catalog reconciliation](../../../tmp/DBW-CUT67-LIVE-1130/i2-home-catalog-changes.jsonl)

## Validation and limits

- The production fixes were already in the cut. R045 uses `b9c4a0addbe` and `20f63d9aa76`. W9 uses `e81caebf9c5`. No product source changed in this replay. [R045 owner](DBW-R045-DIAGNOSE-1130.md) · [SQLite worker owner](DBW-SQLITE-WORKER-1130.md) · [W9 owner](DBW-PERF-FIX-W9-1130.md)
- The original R045 harness returned exit 1 when it expected the rail to remain visible after the deliberate transition into Workbench. Its sentinel assertion had already passed. The SQLite smoke then started in that same tab and asserted the same sentinel again. Manual Retry was clicked during the second outage. On Home-online the automatic refresh settled before the button was visible again. An additional replay from the already-connected state did not reproduce the empty-rail Retry precondition. [Session replay](../../../tmp/DBW-CUT67-LIVE-1130/r045-live.log) · [Same-tab smoke](../../../tmp/DBW-CUT67-LIVE-1130/sqlite-smoke.log) · [Already-connected attempt](../../../tmp/DBW-CUT67-LIVE-1130/r045-joined.log)
- The first activation verifier stopped at the unpaired daemon. The logging reload verifier stopped at `managed-cli` because the stack's managed-CLI slot was empty. Explicit checks confirmed the loaded daemon, Home, signed App and retained native guest used in the replays. [Initial activation](../../../tmp/DBW-CUT67-LIVE-1130/start-resumed.log) · [Logging reload](../../../tmp/DBW-CUT67-LIVE-1130/census-home-reload.log) · [Reloaded identities](../../../tmp/DBW-CUT67-LIVE-1130/loaded-census.json)

## Cleanup

The single browser tab closed. The disposable QA Account delete returned HTTP 200 and a profile readback returned 401. The lane's PostgreSQL container and filesystem fixtures were removed, and its managed QA stack stopped successfully. [Account and tab](../../../tmp/DBW-CUT67-LIVE-1130/retirement.log) · [Fixture ownership](../../../tmp/DBW-CUT67-LIVE-1130/retire-diagnose.log) · [Stack stop](../../../tmp/DBW-CUT67-LIVE-1130/retirement-r2.log)

## Residual risk

The R045 replay exercised manual Retry while offline. Automatic recovery won the reconnect race, so there is no separate live measurement of clicking Retry after Home reports the Machine online. The I2 counts apply to the signed guest CLI Stats entry point.
