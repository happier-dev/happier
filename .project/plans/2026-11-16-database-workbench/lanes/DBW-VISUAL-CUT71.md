# IMPLEMENTED_NOT_VERIFIED · Cut 71: the bed loads Telemetry from the cut (F-C done). All 12 stale-Telemetry rows re-judged in place (11 PASS, 1 OWED). R121 and Q047 judged; 4 defects FIXED in `a0d0414fc80` and `4cc64efdb96`, after-frames OWED on the next cut. `aaae9595c69` and `88275aae3cc` OWED (neither is in cut 71)

**Bed.** `agent-qa-dbw-ui-compose-1126` on nl3, reloaded to PROVEN cut 71 `ad13cddeec4`. PREPARED server/daemon/ui `ad13cddeec44`; export `index-11d82c8d255120a357b6ccec9be5910a.js` at :3018 (`logs/reload71.log`, `logs/job.log`).
- The first attempt (13:20Z) hit the path-plugin reload gate, reverted as `3bbb5814aea`. The retry was READY at 15:53Z.
- One headless tab ran as a systemd unit (KillMode=process), signed in as the retained E2EE visual Account `a2492907…` with the `visual64c` daemon.
- Lab: `.happier/design-lab/database-workbench/shots/` (dbInsights-*, p7Issues-issue/issuep, p7Flows-unknown, p7AddNow-trace).
- Evidence lives in [`.project/tmp/DBW-VISUAL-CUT71/`](../../../tmp/DBW-VISUAL-CUT71/): `frames/`, `pairs/` (lab | live) and `logs/`.

**Brief correction (DBW ORCH 13:3xZ).** `aaae9595c69` (12:01Z) and `88275aae3cc` (12:15Z) both landed after cut 71 (11:55Z). `git merge-base --is-ancestor` fails for both. Both after-frames are OWED on the first cut that carries them, and I did not judge them on 71.

## F-C: Telemetry from the cut

| Check | Result | Evidence |
| --- | --- | --- |
| Before | `happier.telemetry` was a `path` install of `DBW-VISUAL-CUT65-1130/…/installed-fixture/telemetry-plugin` | `logs/plugins-before.json` |
| Switch | `plugins dev unregister <path>`, then `plugins uninstall happier.telemetry`. The uninstall needed one approval, which I pressed in the mounted Inbox. Telemetry storage (79 MB) was kept, with a backup at nl3 `/home/happier/dbw-visual-cut71-backup` | `logs/tel-unregister.json`, `logs/tel-uninstall.json`, `frames/appr/*` |
| After, by loaded identity | Source `bundled`, generation `happier.telemetry:499`, resolvedPath in the daemon's runtime `runtime-2a6e4f…`, whose `source-bundle.json` sourceCapture.revision is `ad13cddeec44`. The loaded chunk carries `b195e1e8993` (marker 1) and lacks `aaae9595c69` (marker 0), as cut 71 should | `logs/plugins-after.json`, `logs/tel-identity.log` |

## Frames (1440 and 390, light and dark)

| Frame | Verdict | Screenshots |
| --- | --- | --- |
| Triage list "● Regressed", 1440/390 (69c F3) | PASS | `frames/tri/list-*` |
| Exception detail, 1440 (69c composition, 65 count, 65 brand mark) | PASS. The page shows "~43 Events · 43 Requests affected" and the Happier mark. The pill still says Regressed because `aaae9595c69` is OWED | `pairs/tri-detail-1440.png` |
| Exception detail, 390 (69c F5) | PASS: the whole title wraps | `pairs/tri-390.png` |
| J2 "Came back after it was resolved" (`b195e1e8993`, cut code) | PASS | `frames/tri/detail-1440-*` |
| Trace detail and resize 1440 → 390 → 1440 (R255) | PASS: the same 500 stays open and all six tabs return. Accepted refinement: three actions (lab: one) wrap "· 0 queries" onto line 2, under the FactLine break rule | `pairs/trace-1440.png`, `frames/tel/trace-*` |
| Telemetry tab Endpoints/Traces | PASS | `frames/tel/endpoints-*`, `traces-*` |
| Monitoring list and check page, 1440/390 (R255) | PASS with **F-E** (routed) | `pairs/check-1440.png`, `frames/mon/*` |
| Services fleet facts | PASS | `frames/svc/fleet-1440-*` |
| R253 failing line at 390 XXL | **OWED**: needs fresh failing telemetry (F-D) | — |
| R121 Insights Statements, 1440 | ACCEPTED with refinements (flat KPI strip, underline tabs, an icon Refresh, and no row byline in the one-line table) | `pairs/ins-statements-1440.png` |
| R121 Statement detail, 1440 | ACCEPTED | `pairs/ins-detail-1440.png` |
| R121 Tables and indexes, 1440 | **FIXED `4cc64efdb96`**: the section had no name or description, the pager sat below the keyboard hints, and row counts were missing at 1440 | `pairs/ins-tables-1440.png` |
| R121 Activity, 1440 | **FIXED `4cc64efdb96`**: no "Running now" heading | `pairs/ins-activity-1440.png` |
| R121 phone (Statements, Tables, Activity) | ACCEPTED: bylines carry rows and scans | `pairs/ins-390.png` |
| D2 Start pressed (stopped dev server) | **FIXED `a0d0414fc80`**: Start vanished for ~20 s with no progress; it now stays and spins while the service starts | `frames/ins/start-pressed-*` |
| Q047 Tab walk | PASS: rail; Refresh; one tab stop with arrows; rows by J/K and Enter; all 5 detail actions; Escape returns to the same row; visible rings | `logs/tabwalk.txt`, `frames/kbd/*` |
| Q047 palette | **FAIL, routed**: ⌘K reaches no Insights verb. There is no plugin API for contextual palette commands | `logs/tabwalk.txt`, `frames/pal/*` |
| Q047 large text (XXL) | Tables, Activity and phone PASS. Statements 1440 **FIXED `4cc64efdb96`**: Mean broke "13 min 00 / s", and the two-line Total time overflowed the one-height table row | `pairs/ins-xxl.png` |

The 12 stale rows are updated in place in DBW-VISUAL-CUT65-1130 (5), LAB-CUT67 (2), CUT68 (1) and CUT69B (4), plus COMPLETENESS rows R188, R253, R255, R121 and Q047. DBW-CUT68-UI-FIX had no Telemetry rows.

## Fixes (commit gate passed; tree = HEAD for each file)

| Commit | Owner | Tests |
| --- | --- | --- |
| `a0d0414fc80` fix(ui): keep a stopped dev server's Start in place while it starts | `WorktreeServiceStart.tsx`, plus `isLocalServiceStarting` exported from `serviceRow.ts` (the row's own status decision) | RED 1 failed, then GREEN 2/2 (`logs/start-red.log`, `start-green2.log`). The serviceRow and databaseWorkbench host suites pass. 3 unrelated failures in `presentationHost.focus` (collection widths) and `modal.dom` (Inspector menu) are unattributed |
| `4cc64efdb96` fix(database-workbench): name Insights sections and keep table cells on one line | `TablesView.tsx`, `ActivityView.tsx`, `StatementsView.tsx` | DBW `src/ui/surface` 152/154. The 2 `workbenchSurfaces` failures reproduce with my hunks bypassed (A/B, bytes sha-identical after restore: `logs/dbw-ab-bypassed.log`), so they are unattributed. DBW typecheck: 2 errors, both in `src/resources.ts`, not mine |

Net mechanism delta: +0 checks, states, timers and error codes. There is +1 export (`isLocalServiceStarting`), which reuses `resolveStatus`. No manifest change.

## Routed findings (one ASK to DBW ORCH)

- **F-D (Telemetry relay).** After the path-to-bundled switch and daemon restart, Preview's env still points at `happier-relay-0ab70b…`, which no longer exists, and a redeploy did not recreate it. The Canary relay exists, yet `/flush` returns 503. The sheet honestly says "last sample 4 hours ago". Evidence: `logs/relay*.txt`, `traffic2.log`.
- **F-E (Monitoring check).** The Error rate head uses `latestTelemetryPoint`, the newest non-empty interval: 33.3%, 4 h old. It sits beside "Error rate — no requests in 10 min" and Routes "51.2% · last 24 hours". The lab draws "—". The same pattern was present on cut 67 (100% vs 17.4%). Owner: DBW-P7-MONITORING.
- **Q047 palette.** No Insights verb is in ⌘K, because there is no contextual plugin command contract. Owner: KBD/P03-PLUGINS with DBW.
- **Approval copy.** The Inbox row reads "Uninstall plugin" without naming the plugin.
- **Rail Tab stops.** Each rail table is its own Tab stop (24 here), not a roving group.

## Residual risk

- After-frames OWED on the next cut for `a0d0414fc80`, `4cc64efdb96`, `aaae9595c69` and `88275aae3cc`. The repo-dev Expo cannot render bundled plugin UI.
- `isLocalServiceStarting` follows the row's status. If a launcher reports `serviceState: 'starting'` with `state: 'unavailable'`, the row reads Unavailable and the page shows Start only while its own press is pending.
- Stale captures: website and docs Insights Tables and Activity, and the Statements table.
- Retired: browser unit stopped, `visual64c` daemon stopped, stack stopped (`/health` 000), fixture containers stopped. Kept: the retained fixture, the Telemetry storage backup on nl3, and the Canary relay container (daemon-managed). Text size was restored to Default.
