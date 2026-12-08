# Fixed on HEAD · DBW-LAB-LOGIC-FIX-1130

`efb0ad3d382` fixes Capture Logs, Waterfall SQL labels, Canary Save, and the stale native PostgreSQL row-plan assertion. The requested regressions pass. The broad UI, Protocol, plugin-ui and databases suites reported adjacent failures. Loaded browser replay is open.

| Row or defect | Verdict | Evidence |
| --- | --- | --- |
| Cut 67 D10 · Capture Logs | **Fixed.** The Worktree shell used the request waiting card for an empty log partition. The shared Capture Logs renderer now uses the same retained log rows for both the list and its empty state. A window with requests and zero logs says “No log lines in this window.” | Mounted RED 2 failed, GREEN 21 passed, including a pushed log and no waiting state when it appears. [Cut 67 frame](../../../tmp/DBW-VISUAL-LAB-CUT67-1130/frames/capture/logs-1440-light.png) · [RED](../../../tmp/DBW-LAB-LOGIC-FIX-1130/logs-red.log) · [GREEN](../../../tmp/DBW-LAB-LOGIC-FIX-1130/logs-green.log) |
| R071 / Cut 67 D11 · SQL shape | **Fixed.** Shared Capture's Waterfall label path displayed the retained query fingerprint shape verbatim. It now uses the R071 formatter that already handles split cast tokens. Parameter and list casts read `?::integer`. | Native-shaped RED 2 failed, GREEN 6 passed. Telemetry's Waterfall consumer 4 passed. [RED](../../../tmp/DBW-LAB-LOGIC-FIX-1130/sql-red.log) · [GREEN](../../../tmp/DBW-LAB-LOGIC-FIX-1130/sql-green.log) · [Consumer](../../../tmp/DBW-LAB-LOGIC-FIX-1130/sql-waterfall.log) |
| R255 · Canary Add check | **Fixed.** The Workflow host selects the retained Automation IDs before Save. The schema from `49b603d1aea` rejected the legitimate combination of exact `automationIds` and `details: true` before the Home request. The write never reached validation of the DBW-produced definition. The adopted Workflow schema hunk accepts the details selector. The host classifies a malformed read as `content_unavailable` and create validation as `invalid_input`. The form shows the localized Workflow reason and preserves the code. | Live caught exception [Cut 67](../../../tmp/DBW-VISUAL-LAB-CUT67-1130/logs/addcheck3.log). Exact historical schema rejected at `automationIds` with “Automation ID selection requires a summary page.” Composed host reproduced `storage_unavailable` for malformed retained content. GREEN 309 Protocol tests and 14 mounted Add check cases, including successful Save and invalid definition refusal. [Host RED](../../../tmp/DBW-LAB-LOGIC-FIX-1130/canary-red.log) · [Host GREEN](../../../tmp/DBW-LAB-LOGIC-FIX-1130/canary-green.log) · [Mounted](../../../tmp/DBW-LAB-LOGIC-FIX-1130/ui-canary.log) |
| Native `rowPlans.integration` | **Attributed and fixed.** W8 `1fd70604866` removed `identity.original` when it compacted row identity. The test still expected it. The assertion now checks the current wire identity while keeping the native index, returned cell and keyset checks. | Exact historical worker runs below. [Source boundary](../../../tmp/DBW-LAB-LOGIC-FIX-1130/row-source-basis.log) · [Native GREEN](../../../tmp/DBW-LAB-LOGIC-FIX-1130/row-final-worker.log) |

## Native regression boundary

Each runnable revision used its own nl3 worker install and a disposable native PostgreSQL 16 instance.

| Requested basis | Tested commit | Result |
| --- | --- | --- |
| Initial HEAD | `2df0b509cb6` | [FAIL](../../../tmp/DBW-LAB-LOGIC-FIX-1130/row-head-worker.log), missing `identity.original` |
| Parent of `aa53fbcf2fc` | `13d7184e183` | The test is absent. `aa53fbcf2fc` adds it. |
| Parent of `78917aaee89` | `fe559f1c8c7` | [PASS](../../../tmp/DBW-LAB-LOGIC-FIX-1130/row-pre-w3-worker.log) |
| Parent of W8 `1fd70604866` | `67df3b26d99` | [PASS](../../../tmp/DBW-LAB-LOGIC-FIX-1130/row-pre-w8-worker.log) |
| Parent of `5350001d46c` | `699ce1edf42` | [FAIL](../../../tmp/DBW-LAB-LOGIC-FIX-1130/row-pre-535-worker.log), same assertion |
| Parent of `35509573664` | `0e169f31758` | [FAIL](../../../tmp/DBW-LAB-LOGIC-FIX-1130/row-pre-355-worker.log), same assertion |
| Shared source carrying `efb0ad3d382` | post-fix | [PASS](../../../tmp/DBW-LAB-LOGIC-FIX-1130/row-final-worker.log) |

## Validation

- Production typechecks for [Protocol](../../../tmp/DBW-LAB-LOGIC-FIX-1130/protocol-type.log), [plugin-ui](../../../tmp/DBW-LAB-LOGIC-FIX-1130/plugin-ui-type.log) and [databases](../../../tmp/DBW-LAB-LOGIC-FIX-1130/db-type.log) each finished with zero diagnostics. The changed packages' non-App runtime modules loaded from source. The [private-index commit gate](../../../tmp/DBW-LAB-LOGIC-FIX-1130/logic-commit.log) passed.
- The fixed-revision App compiler finished on `efb0ad3d382` with **4,095 diagnostics**, zero on the lane's changed lines and zero in its changed production files. A full parent-to-commit diagnostic delta was unavailable. The live worker had stopped before compilation with `BUILD_INPUTS_CHANGED` in `deployment-protocol` declaration preparation. Earlier nl3 attempts returned a publication lease error. [Fixed replay](../../../tmp/DBW-LAB-LOGIC-FIX-1130/ui-exact-type.log) · [nl1 prep](../../../tmp/DBW-LAB-LOGIC-FIX-1130/ui-nl1-type.log) · [nl3 admission](../../../tmp/DBW-LAB-LOGIC-FIX-1130/ui-final-type.log)
- The broad Protocol run reported failures outside the deciding trigger and Automation schema suites. Its observed failure evidence is retained. [Protocol suite](../../../tmp/DBW-LAB-LOGIC-FIX-1130/protocol-full-test.log)
- Database suite 189 passed, 15 skipped, 4 failed. All four reproduce at initial HEAD. One joins the managed MySQL read-role fixture with the driver session metadata probe. Three require the missing `sqlite3` executable. [Suite](../../../tmp/DBW-LAB-LOGIC-FIX-1130/db-green.log) · [Exact baseline](../../../tmp/DBW-LAB-LOGIC-FIX-1130/db-baseline-adjacent.log)
- plugin-ui Vitest suite 2,877 passed, 6 failed in package boundaries, presentation export ownership and PageAnatomy. The changed Capture suite passed. [Suite](../../../tmp/DBW-LAB-LOGIC-FIX-1130/plugin-ui-test.log)
- UI adjacent 95 passed. The full health setup file had 41 passes and one failure in the separate Configure source form's `investigation.mode` field assertion. All Add check cases passed. [Workflow and Deployment](../../../tmp/DBW-LAB-LOGIC-FIX-1130/ui-workflow.log) · [Full health setup](../../../tmp/DBW-LAB-LOGIC-FIX-1130/ui-canary-full.log)

Net mechanism delta. −1 use of the generic request waiting card for Logs, +1 existing formatter call for a retained query label, +2 classifications using existing Workflow failure codes at the read and write validation boundaries. The exact selector admits one pre-existing field combination. No new error codes, files in the runtime, timers or retries. Worktree and Deployment Capture both consume the shared Logs and query presentation owners. The existing separate raw SQL body and fingerprint grouping paths preserve their data contracts. The public feature descriptions continue to apply.

## Residual risk

Loaded browser replay needs the Billing fixture on an export that includes `efb0ad3d382`. Cut 67 predates the changes and the visual lane stopped its stack. Replay Worktree Capture Logs with retained requests, a query span in a Capture Waterfall, and Canary Telemetry → Traces → `GET /checkout` → Add a check → Save, then verify one saved check and a one-sample Monitoring read. The historical controller and nl3 scratch replicas were retired. No visual Account or running service was created by this lane. [Retirement](../../../tmp/DBW-LAB-LOGIC-FIX-1130/history-replica-retirement.log)
