# Cut 71 Database Workbench machinery

**PARTIAL.** Cut 71 passed mounted PostgreSQL statement correlation, `projects.open`, the populated Triage declaration re-measure, and the PostgreSQL Ask/Approve replay. The exact concurrent R2 soak and full decrypt coverage remain open.

| R2 operation | Verdict | Cut 71 evidence |
|---|---|---|
| 1. Open | PASS | Mounted PG, MySQL and SQLite during preflight and soak. `soak-browser.json` |
| 2. Read rows | PASS | Mounted `orders` in all three engines. One MySQL Rows attempt failed during the loaded soak. `soak-browser.json` |
| 3. Read structure | PASS | Mounted `customer_id` in all three engines. `soak-browser.json` |
| 4. Apply row edit | PASS | Mounted Review and Apply changed the fixture note in PG, MySQL and SQLite. One native row read back per engine. `maintenance-edit-browser.json`, `readback-mounted-pg.log`, `readback-mounted-my-sq.log` |
| 5. Console | PASS | Read PG/MySQL/SQLite. Approved one PG Console write in the mounted review and read row 8 back natively. `maintenance-*-browser.json`, `readback-mounted-pg.log` |
| 6. Stats | PASS for mounted PG Tables | 50 + 50 distinct rows and one table-statistics SQL call per page. `f1-pane-native-single.json` |
| 7. Capture | PASS | One loaded 1,000-query wire batch added 1,000 native Target PG calls and 1,000 retained SQLite wire records. Mounted Capture Queries readback presented 36 rows. `capture-runtime.jsonl`, `readback-after-{soak,1000}.log`, `readback-browser.json` |
| 8. Collector | PASS | Mounted redeploy recovered the retained exporter's `ENOTFOUND`. Traces, metrics and logs each returned 200 with zero rejection. The selected Environment storage retained 50 spans, 20 metric points and 50 marked logs. `collector-batch.log`, `readback-collector.log` |
| 9. Monitoring overview | PASS | Mounted Environment metrics showed 10 MB heap and 10 active requests for `web` version `cut71`. First read counted 23 versioned Home HTTP and two WS RPCs. The filtered run counted 38 Home HTTP and four WS RPCs. `monitoring-browser.json`, `monitoring-overview-initial.json` |
| 10. Ask and Replay | PASS for approval and native mutation | Warm fixture Session created an own pending artifact. Mounted Approve replay committed the expected PG change. `ask-mounted-census.json` |
| `projects.open` | PASS | Actual source CLI request and mounted Approved or Executed state. `project-invoke.json`, `project-approval.jsonl` |

## Runtime and evidence

- Cut `ad13cddeec4`, Systemic PROVEN 13:13Z. Loaded isolated `agent-qa-dbw-cut70-machinery` E2EE Home on nl3. Server `991f551f73504513`, daemon `80cf5052c4189897`, mounted web export `index-11d82c8d255120a357b6ccec9be5910a.js`. Identity and the healthy Home probes are in `loaded-identities.json`. Managed CLI verification was unavailable after activation. The source CLI and mounted UI reached one active fixture Machine.
- O-MACH #239 slot #3 opened at 13:54Z. The run started at 14:02:50.992Z on nl3. Chromium ran on nl3, PID `1529382`. The controller sequenced browser actions. P03 marked timings under load provisional at 13:41Z. The evidence retains measured host loads with timing windows.
- Evidence files below are in `.project/tmp/DBW-CUT71-MACHINERY/`. The retained Cut 70c and R2 recipes are [Cut 70](DBW-CUT70-MACHINERY.md) and [R2 machinery](DBW-LIVE-PROFILE-MACHINERY-1130.md).

## Mixed workload and paired memory

The 30-minute nl3 wire window finished 182 groups of 25, **4,550/4,550**, with zero emitter errors. The retrospective SQLite read found 4,551 wire records with the same normalized SQL shape, including one preflight query. `soak-runtime.jsonl`, `readback-after-soak.log`.

| Wire group | Daemon heap used (B) | Daemon RSS / PSS (KiB) | Daemon FDs | Server RSS / PSS (KiB) | nl3 1/5/15m load |
|---:|---:|---:|---:|---:|---|
| 0 | 489,725,960 | 871,484 / 786,179 | 64 | 616,488 / 540,793 | 52.59 / 44.06 / 39.40 |
| 30 | 461,713,888 | 1,081,380 / 996,160 | 63 | 638,424 / 562,817 | 37.66 / 43.23 / 40.59 |
| 60 | 489,462,736 | 1,115,868 / 1,031,007 | 63 | 636,952 / 561,321 | 47.63 / 41.53 / 40.36 |
| 90 | 444,408,120 | 860,232 / 775,423 | 63 | 642,316 / 566,656 | 34.92 / 42.11 / 41.36 |
| 120 | 470,733,400 | 881,168 / 796,317 | 64 | 636,964 / 561,263 | 41.03 / 36.07 / 38.59 |
| 150 | 487,111,728 | 868,956 / 784,072 | 65 | 648,036 / 572,314 | 38.31 / 37.69 / 38.58 |
| 180 | 460,029,032 | 894,424 / 809,582 | 63 | 645,264 / 569,642 | 28.21 / 31.72 / 35.83 |
| 182 | 528,460,384 | 919,192 / 834,327 | 64 | 646,684 / 571,027 | 29.67 / 31.74 / 35.70 |

Both PIDs and their process start times stayed fixed. Each daemon heap reading through `/doctor/vitals` has `smaps_rollup` readings immediately before and after it. Final daemon PSS was 48,148 KiB above start and below the group-60 peak by 196,680 KiB. These are ordinary heap observations. R2 forced GC at each principal checkpoint. Retained-heap growth remains unresolved.

The mounted rotation uses the Workbench's Rows and Structure views, every-third PostgreSQL Tables and indexes, and every-fifth Capture Queries. R2 directly requested 50 ordered rows, `stats.read size` and a 25-row Capture page. Cut 71 used normal view defaults. **180/182** mounted cycles passed across 59 PG, 60 MySQL and 61 SQLite, with 36 Capture readbacks. MySQL Rows failed once at cycle 109 and PostgreSQL open once at cycle 168. At most 123 cycles fit inside the 30-minute wire and memory window, derived by adding measured cycle durations and scheduled waits. Browser controller one-minute load ranged from 55.14 to 1,003.73. The exact concurrent R2 recipe remains open. `soak-browser.json`, `soak-summary.json`.

## Approval census

| Window | Cut 71 Home PG / HTTP | R2 Home PG / HTTP | Cut 71 decrypts | R2 decrypts |
|---|---:|---:|---|---:|
| Isolated Ask | 1,703 / 93 | 1,333 / 99 | 13 daemon AES-GCM, 7 main-page WebCrypto | 134 total, 44 daemon AES-GCM |
| Mounted Approve + Replay | 720 / 60 | 507 / 54 | 13 daemon AES-GCM, 0 main-page WebCrypto | 76 total, 24 daemon AES-GCM |

The fresh Ask ran from warmed Session submission through the canonical open-artifact lookup. Counts are from `pg_stat_statements` on the isolated Home and versioned HTTP at the Home server. The mounted browser accounted for 19 of the Ask HTTP requests and 34 of the replay requests. An independent replay measured 692 PG calls and 56 Home HTTP requests. Native PG showed `Order note 12` before the mounted decision and `replayed-approval-live` after. Browser nacl, workers, and Session child cryptography remain unmeasured. `ask-mounted-census.json`, `ask-mounted-census-resumed.json`. P03 ORCH received the fresh census after the earlier 13:59Z partial post.

An additional capture retained phase-bracketed query IDs. The Ask added 1,676 calls across 248 fingerprints and Replay added 665 across 97. Both totals reconcile with the sum of fingerprint deltas. Those are journey-wide counts. P03-APPROVALS-CUT's separate approval decision measured about 114 calls on the earlier owner and 113 after `50d568e34d3`. Individual HTTP-request-to-SQL attribution remains open. `ask-fingerprint-deltas.json`, `ask-mounted-fingerprints.json`.

## Mounted PostgreSQL statement correlation

**PASS.** The single mounted Insights → Tables and indexes tab selected `scale_3k.s10`. Both distinct 50-row pages added exactly one top-level call to query ID `6977790407277678622`, the size-ordered table-statistics SQL. The boundary was 16,384 → 16,384 B, with two then one browser WS RPC and zero versioned browser Home requests. Page one also issued one separate native statement. `f1-pane-native-single.json`.

An earlier probe targeted the relation catalogue. A later exploratory probe briefly opened a second tab after the 30-minute memory window. I closed the added tab and used the completed single-tab rerun as the deciding measurement.

## Triage → Exceptions

One cold declaration response transferred **7,791,563 B** before the populated list's first data query. Cut 70c transferred 17,008,705 B across 10 responses, a reduction of 9,217,142 B (54.19%). The list query transferred 5,498 B. Detail transferred zero declaration bytes, 2,513 B of data, and 110,790 B of assets. Stack trace and Occurrences opened. Verified `d3b14ad8b49` is in the Cut 71 ancestry. `triage-census.json`, `exceptions-populated-cdp.json`. P03-PLUGINS-FIX received the result at 13:36Z.

## Fixture retirement

The Environment and Project Source disappeared from Home after their owning Actions. Account deletion returned 200 and the profile readback returned 401. Stopped the named stack and Chromium PID 1529382. Verified the three sampled PIDs, fixture database containers, Collector Compose resources, and remote fixture files were absent. `cleanup-*.log`. No paid or pooled credits were used.

## Residual risk

- The loaded browser sequence missed the synchronized 182-cycle gate. Captured errors show only the failing operation, so the two failures remain unattributed. The exact R2 timing and post-GC retention comparisons remain open. The individual native counts and sampled memory values remain usable.
- The Check now diagnostic reached the mounted check detail. Its saved `GET /checkout` check had no requests in its 10-minute window and showed Health unknown. A streak with live requests remains unverified. `monitoring-check-now.json`, `monitoring-browser.json`.
- No production source changed. The replays recovered the Console selector and stale Collector fixture. The full decrypt census and per-request SQL attribution remain open. P03 ORCH and P03-APPROVALS-CUT received the measured counts and fingerprints.
