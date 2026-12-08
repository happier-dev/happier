# IMPLEMENTED_NOT_VERIFIED · Cut 72b: 7 frames judged, 5 PASS. 3 defects FIXED and committed: `94359f04581` (plugin-ui) and `e646bc05cc9` (Database Workbench). Their after-frames are OWED on the next cut. Telemetry loads from the cut.

**Bed.** `agent-qa-dbw-ui-compose-1126` on nl3, reloaded to fully PROVEN cut 72b `3538d50c0eb`.
- The reload ran as a systemd unit with KillMode=process: START at 22:11Z, READY at 23:40Z. Most of the 89 minutes went to waiting for the nl3 source-bundle admission queue and publication lease.
- PREPARED server, daemon and UI at `3538d50c0ebf`. The export is `index-c40e02373dec06dd60ccad3a2e52485b.js` at :3018 (`logs/job.log`, `logs/reload72.log`).
- One headless tab ran as a unit, signed in as the retained E2EE visual Account `a2492907…` with the `visual64c` daemon.
- Lab: `.happier/design-lab/database-workbench/shots/`. Evidence is in [`.project/tmp/DBW-VISUAL-CUT72/`](../../../tmp/DBW-VISUAL-CUT72/): `frames/`, `pairs/` (lab | live) and `logs/`.

**Telemetry is loaded from the cut, by loaded identity** (`logs/plugins.json`, `logs/tel-identity.log`):
- `happier.telemetry` source is `bundled`, generation `:83` (applied).
- Its resolvedPath is in runtime `runtime-676e85…`, whose `source-bundle.json` revision is `3538d50c0ebf…`.
- The loaded bundle no longer has the pre-`aaae9595c69` ternary `?"Regressed":"Open"` (0 hits).

## Frames (1440 and 390, light and dark)

| Frame | Verdict | Screenshots |
| --- | --- | --- |
| `aaae9595c69`: Regressed is said once | **PASS.** The detail meta line leads with "● Regressed" and the state pill reads "Open". The list keeps "● Regressed" as its Signal. The lead is amber while the list's Signal is rose. That is an accepted refinement under the polish-1130 ruling (`be0c24d0a84`, the test asserts it), so the lab's rose is outdated there | `pairs/tri-detail-1440.png`, `pairs/tri-390.png`, `pairs/tri-meta-light.png` |
| `88275aae3cc`: stopped database shows the scoped unavailable state with Try again, and recovers | **PASS, with FIXED copy.** Only `dbw-visual-64c-pg` was stopped. The page showed the unavailable state with Try again. After restarting the database, Try again restored the Workbench. **FIXED `e646bc05cc9`:** the title was one long instruction ("The database connection is unavailable, so check that…"). It now reads "The database isn't answering" with the next step as its description (lab dbFind/offline). After-frame OWED. **Routed (D2):** the lab keeps the database rail beside the state, but live the whole page is the state, as the stopped-dev-server state also is | `pairs/unavail-1440.png`, `pairs/unavail-390.png` (incl. `unavail2/recovered-*`) |
| `a0d0414fc80`: Start stays and spins | **PASS.** At 1.2 s, Start is still in place, disabled with its spinner. By 4 s the database is open on Insights. When the database itself is down, Start hands over to the unavailable state (correct) | `pairs/start2-seq.png`, `pairs/start-seq.png` |
| `4cc64efdb96`: Insights headings, Rows column, pager, one-line cells | **PASS.** Tables has its name, description and Rows column, with one-line cells and the hints below the table. Activity has "Running now". Phone bylines carry the rows and scans | `pairs/ins-1440.png`, `pairs/ins-390.png` |
| `ec0c91d0dff`: no-traffic check shows the no-data head | **PASS.** The Error rate figure and both chart heads read "—" with "no requests in 10 min". **Routed (pre-existing on cut 71):** the error chart draws a straight line across a 6-hour gap and ends at the last point rather than "now". The lab draws the gap ("no requests since 19:20") | `pairs/check-1440.png`, `pairs/check-71-vs-72.png`, `pairs/mon-390.png` |
| `2b9c9ee3e74`: rail is one Tab stop with arrows and Enter | **PASS on the Workbench page, with FIXED focus loss.** Only the selected row has tabindex 0. Arrows move a visible ring. Enter opens a table and keeps focus. **FIXED `e646bc05cc9`:** Enter on a schema disclosure dropped focus to the body, because folding remounted the group (`OpenSchemaGroup` and `NavigationList.Group` were rendered under one key). The new test went RED, then GREEN. Live after-walk OWED. **Session rail not walked:** the bed has no Session, and making one needs an agent turn. It uses the same `WorkbenchRailList` | `logs/tabwalk.txt`, `pairs/kbd-rail-enter.png`, `frames/kbd/*` |
| R253: failing-check line at 390, XXL, fresh failing telemetry | **PASS, with FIXED alignment.** After a redeploy and a daemon start, 7 of 10 requests failed and `/flush` returned 200. The row reads "Failing · Error rate 70% over 10 min, limit 30% · since 1:11 AM" in full, in both themes. **FIXED `94359f04581`:** "Failing ·" sat centred between the cause's two lines. The fix was previewed by applying the same style in the live DOM, so the after-frame on a cut is OWED | `pairs/r253-390-xxl.png`, `pairs/r253-fix-crop.png` |

## Fixes (commit gate passed; tree = HEAD for my hunks)

| Commit | Owner | Tests |
| --- | --- | --- |
| `94359f04581` fix(plugin-ui): keep a row's state word on the first line of a wrapping byline | `Collection.tsx` `bylineLeadStyle` gets `alignSelf: 'flex-start'`. Styling only: one-line bylines and short element lines (bars) still centre | plugin-ui Collection, NavigationList and capture: 393/393. UI ServiceCheckList and DeploymentEnvironmentRows: 18/18. plugin-ui typecheck clean |
| `e646bc05cc9` fix(database-workbench): keep a folding schema's focus and name a refused database briefly | `WorkbenchRail.tsx`: one `SchemaGroup`, and only an open schema mounts `SchemaRelations`, which reports the count. `WorkbenchPage.tsx`: title and description | New test: RED (`logs/rail-red.log`) then GREEN. DBW `src/ui/surface`: 157/157. DBW typecheck clean |

Net mechanism delta: +1 component state (the open schema's count, lifted from its reader) and −1 component (`OpenSchemaGroup`, folded into `SchemaGroup`). There are +0 checks, timers and error codes. There are 2 new inline translation keys (`plugins.database.targetUnavailable.*`), following the `serviceStopped.*` pattern.

## Routed findings (one ASK to DBW ORCH)

- **F-D, reproduced on 72b (owner: DBW-CUT72-COLLECTOR).** A redeploy pointed Preview at relay `happier-relay-b7bdb46e…` but did not create it, and `/flush` returned 503. A daemon start created it. Evidence: `logs/traffic1-3.log`.
- **D2 (owner: DBW Workbench).** The connection and stopped-dev-server states replace the whole page, while lab dbFind/offline keeps the rail's identity and navigation.
- **Check chart (owner: DBW-P7-MONITORING).** The chart interpolates across gaps and its axis ends at the last point rather than "now". This was pre-existing on cut 71.
- **Bed note.** Host port 127.0.0.1:32802 on nl3 is held by another process's client connection to Postgres. `dbw-visual-64c-pg` was recreated on 127.0.0.1:15432 with the same data volume. The old container is kept as `dbw-visual-64c-pg-port32802`, the worktree `.env` now points at 15432, and the old `.env` is at nl3 `/home/happier/dbw-visual-cut72-env-backup`.
- **repo-dev Metro is broken.** The bundle returns 500 because of a duplicate `PROJECT_SETUP_ARTIFACT_KIND_V1` import in another lane's uncommitted `packages/protocol/src/artifacts/artifactSharingV1.ts`. The author is unknown. This blocked a source render of my plugin-ui fix.

## Residual risk

- After-frames OWED on the next cut for `94359f04581` (R253 row) and `e646bc05cc9` (unavailable copy and schema fold focus). R253's fix was seen only as a live-DOM style preview.
- `bylineLeadStyle` is shared by about 10 consumers. A byline element taller than one text line (other than wrapped text) now top-aligns its lead instead of centring it. I found no such consumer, and the tests pass.
- Session rail Tab walk not exercised live. Stale captures: none new.
- Retired: browser unit stopped, `visual64c` daemon stopped, stack stopped (`/health` 000). Fixture containers stopped: Preview, Canary and `dbw-visual-64c-pg`. Text size was restored to Default. Kept: the retained fixture, the daemon-managed relay containers and the renamed old database container.
