# PARTIAL · Cut 64c visual pass: R048, R147 and R071 verified; four new defects fixed on HEAD and owed on the next cut; Telemetry blocked by a deleted fixture

On the loaded Cut 64c export, the Cut 61 rail failure is gone at 1440 and 1000 px. The Connect Review names the connection and has a primary action. SQL reads `select ?::integer as id` in Capture Queries and Workbench Statements. Waiting Activity sessions read **Waiting**. Judging the whole pages found four more defects. Each is fixed at its owner with RED → GREEN and committed. They postdate 64c, so they are judged on the next cut: `e0f518c1a65`, `1f622bb2d67`, `894a7604873` and `1f493c7a03e`. Neither Telemetry check could be judged. The fixture behind them, `.project/tmp/DBW-VISUAL-FIXTURES-1128/e2ee` (keys, CLI home and worktree), was deleted at 23:17:37Z.

Basis: stack `agent-qa-dbw-ui-compose-1126` on nl3, served at `:3016` (it moved from `:3020`, which another process holds). Cut 64c `d86177e9d48`, export `index-8b9880300fbbbd3924f20e3eecc167b0.js`, Home `srv_LS41VXLeny45rit3HXlHj4deP32B7W01`. Owing to the fixture loss I built a new fixture:

- a disposable E2EE account `a2492907…`;
- stack identity `visual64c`, whose daemon runs the 64c source bundle on nl3;
- project `worktree-billing` on nl3, with a Capture service that sends OTLP spans;
- PostgreSQL `dbw-visual-64c-pg` (pg_stat_statements, `billing` and `billing_dev`), plus Saved Secret connection **Billing reports**.

I used one headless tab. Frames are in `.project/tmp/DBW-VISUAL-FINAL-64C-1130/frames/`, and the recovery key is in `fixture/owner/`.

| Row | Verdict | Evidence | Notes |
| --- | --- | --- | --- |
| R042 Connect | PARTIAL. 64c PASS for name and primary; new defect fixed in `e0f518c1a65` | `connect/review-{1440,390}-{light,dark}`, `connect/form-saved-1440-light` | The Review shows "Connection name: Billing reports", with **Test and connect** and **Connect database** as filled primaries. Defect: the title-only confirmation repeated "Connect this database?" as its body. Root cause: `pluginSurfaceFeedback.ts` used the title when no body was declared. The fix lives in the shared plugin confirmation presenter and drops a repeated title. Tests: RED in `logs/r042-body-red.log`; GREEN 44/44 for feedback and 18/18 for app-shell confirmations. |
| R048 retained rail at 1440 | VERIFIED | `rail/{ins-billing,db-after,ins-after}-1440-{light,dark}` | After the Insights rail switched to Billing reports and both rails remounted, no placement prompt appeared. Each rail kept its own database. |
| R147 at 1000 px and keyboard | VERIFIED | `rail/*-1000-*`, `rail/kbd-tab*-1000-light` | Both rails are overlays with no prompt. Tab from the Insights picker moves into the rail's rows, with a 2 px outline. |
| R071 SQL display | VERIFIED | `queries/{queries,query-detail}-1440-{light,dark}` | Capture Queries, the detail title and Statements all show `select ?::integer as id`. Accepted refinement: at the ~386 px list width, a clipped "ts 34" fragment of Statements sits beside the selected Queries tab. |
| R155 Insights at 390 px plus build | PARTIAL. Label PASS; build PASS; two defects fixed | `activity/activity-{390,1440}-{light,dark}`, `activity/src-activity-*`, `logs/r155-build.log` | The package build exited 0 on nl3 at HEAD `7db1531`. With a real lock wait, the 64c rows read Waiting. Defect 1: Connections said "3 working" beside two waiters. Fixed in `1f622bb2d67`: one `isWaiting` decides this for the rows, the caption and the split, which the Overview also draws. Defect 2: the blocker's "Blocking 2 others" was truncated off, and on phones Cancel activity squeezed the statement. Fixed in `894a7604873`: the hold leads the line, and `accessoryWraps` moves Cancel below the statement. The source App render confirms both fixes. Insights suites pass 103/103. |
| R253 phone largest-text threshold | PARTIAL. Reproduced; fixed in `1f493c7a03e` | P7 `continuation6-cut64d-frames/monitoring-orca-{light,dark}-390.png` | The row reads "Error rate 40% over 10 min, limi…". Root cause: `CheckByline` kept the cause to one line on narrow rows. The cause now takes 2 lines, as it does in the table. RED is in `logs/r253-red.log`; GREEN 16/16. My stack had no collector fixture, so the live check is owed. |
| R255 Orca matrix and trace resize | NOT ACCEPTED (frames) | P7's 8 frames | The Services frames are focus states: an open Columns menu and a tooltip cover the rows. At 390, "GET /checkout not passing" wraps above its state word, indented about 96 px. At 1440, Monitoring crowds the Check column. There are no trace-resize frames. |
| Telemetry issue count `a202388c63d` | BLOCKED | n/a | Needs a deployed collector that ingests exceptions; Worktree capture does not write issues. The fixture was deleted. |
| Telemetry brand mark `79c0bd802d3` | BLOCKED | n/a | Needs a Machine with a source-updated Telemetry plugin and a configured Happier exceptions source. |

Judge on the next cut, not failures: my four commits above, and the Workbench perf lane's rail, console, structure and bundle commits made after 64c.

## Other findings (routed, not fixed)

- **Activity stalls under a lock (functional).** While an `ACCESS EXCLUSIVE` lock held `orders`, the Workbench's own catalog read was blocked in `pg_stat_activity` with application name `happier-database-workbench`, so a reloaded Activity tab and the schema tree stayed in skeleton until the lock ended. This is the moment Activity exists for. The owner is the DBW read scheduling; see `logs/lock-sessions.log`.
- **Capture gaps.** Dev servers Traces reads "Capture on with gaps · 460 events weren't kept", and Queries lists only one of the three statements in each request. The cause was not diagnosed. The owner is Capture.
- **Capture Review.** "Turn on capture?" shows `Project {"serverId":…}` as raw JSON, because its confirmation declares no fields. The owner is the capture configure Action metadata.
- **Inbox.** Inbox shows "Couldn't load everything · Some items may be missing" for a fresh account. The floating phone tab bar clips its second icon.

## Checks

| Check | Verdict | Pointer |
| --- | --- | --- |
| Reload to 64c | READY at `:3016`, health 200, PREPARED server/daemon/ui `d86177e9d48c` | `logs/reload.log`, `logs/stack-info.json` |
| Focused tests | feedback 44/44 · app-shell 18/18 · Insights/Workbench 103/103 · ServiceCheckList 16/16 | `logs/*-green.log` |
| Adjacent app-shell plugin suites | 57 failures in projection and activation suites (`activation_failed`, `plugin_ui_action_host_unavailable`), none on confirmation text; unattributed | `logs/r042-body-green.log` |
| Commits | `e0f518c1a65` · `1f622bb2d67` · `894a7604873` · `1f493c7a03e`; tree equals HEAD for my files | `logs/commit-*.log` |

## Residual risk

- My two DBW fixes and the R042 body fix were seen only on the source App (R155) or in tests (R042, R253); R042 and R253 still need a live look. The source Expo was stuck on its boot screen near the end.
- R253 and R255 need P7's collector fixture, or a rebuilt one, for any live frame. The deleted visual fixture also leaves R188 regressions without a bed.
- Fixture left in place for the next pass: account `a2492907…` and its project and connection in the stack DB, identity `visual64c` (daemon stopped) and the nl3 container `dbw-visual-64c-pg` (stopped) with directory `/home/happier/dbw-visual-64c`.
